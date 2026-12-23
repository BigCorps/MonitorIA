#!/usr/bin/env python3
"""Continuous, bounded Onii evidence preservation and automatic daily recovery."""
import argparse, bisect, collections, hashlib, importlib.util, json, os, pathlib, re, shutil, stat, subprocess, tempfile, threading, time, urllib.error, urllib.parse, urllib.request

GIB=1024**3
RETENTION=72*3600
MAX_BYTES=24*GIB
MIN_FREE=20*GIB
HELPER_SHA="03932c6793ac7a776c7edd6abeb5c3450b8df259f02434eba1aad45e8db222e9"
NAME=re.compile(r"^\d{13}-\d+\.ts$")

def log(*args):
    print(*args,flush=True)

def load_helper(path):
    if hashlib.sha256(path.read_bytes()).hexdigest()!=HELPER_SHA:
        raise ValueError("helper_integrity")
    spec=importlib.util.spec_from_file_location("onii_recovery",path)
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

def private_dir(path):
    path.mkdir(parents=True,exist_ok=True,mode=0o700)
    st=path.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid!=0 or st.st_mode&0o077:
        raise ValueError("archive_permissions")

def api(helper,token,day=None,body=None):
    params={"daily":"1"}
    if day: params["day"]=day
    req=urllib.request.Request(helper.API+"?"+urllib.parse.urlencode(params),
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization":"Bearer "+token,"Content-Type":"application/json","Accept":"application/json"})
    with helper.OPENER.open(req,timeout=30) as response:
        obj=json.loads(response.read(4*1024*1024))
    if obj.get("ok") is not True: raise RuntimeError("api")
    return obj

def inventory(archive,now,purge=False):
    total=count=0
    for file in archive.iterdir():
        if not NAME.fullmatch(file.name):
            if purge and file.name.startswith(".copy-"):
                try:
                    st=file.lstat()
                    if stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_mtime<now-3600: file.unlink()
                except FileNotFoundError: pass
            continue
        try:
            st=file.lstat()
            if not stat.S_ISREG(st.st_mode): continue
            if purge and st.st_mtime<now-RETENTION:
                file.unlink()
            else:
                total+=st.st_size; count+=1
        except FileNotFoundError: pass
    return total,count

def copy_segment(source,target,expected):
    # Copy a closed, stable file into the private archive; never move or delete source.
    fd=os.open(source,os.O_RDONLY|os.O_NOFOLLOW)
    tmp=None
    try:
        with os.fdopen(fd,"rb") as stream:
            before=os.fstat(stream.fileno())
            if not stat.S_ISREG(before.st_mode) or before.st_size!=expected.st_size or before.st_mtime_ns!=expected.st_mtime_ns: return False
            with tempfile.NamedTemporaryFile(dir=target.parent,prefix=".copy-",delete=False) as out:
                tmp=pathlib.Path(out.name)
                shutil.copyfileobj(stream,out)
                out.flush(); os.fsync(out.fileno())
            after=os.fstat(stream.fileno())
            if (before.st_size,before.st_mtime_ns)!=(after.st_size,after.st_mtime_ns) or tmp.stat().st_size!=before.st_size: return False
            os.utime(tmp,ns=(before.st_atime_ns,before.st_mtime_ns))
            try: os.link(tmp,target)
            except FileExistsError: return False
            return True
    finally:
        if tmp is not None: tmp.unlink(missing_ok=True)

def preserve(source,archive,window,total,now):
    start,end=window
    added=count=0
    limited=False
    for root,dirs,files in os.walk(source,followlinks=False):
        dirs[:]=[d for d in dirs if not pathlib.Path(root,d).is_symlink()]
        for name in sorted(files):
            if not NAME.fullmatch(name): continue
            file=pathlib.Path(root,name); target=archive/name
            if target.exists() or target.is_symlink(): continue
            try:
                st=file.lstat()
                if not stat.S_ISREG(st.st_mode) or not st.st_size or not max(start+10,now-RETENTION)<=st.st_mtime<=min(end,now-5): continue
                if total+added+st.st_size>MAX_BYTES or shutil.disk_usage(archive).free-st.st_size<MIN_FREE:
                    limited=True; continue
                if copy_segment(file,target,st):
                    added+=st.st_size;count+=1
            except FileNotFoundError: continue
    return added,count,limited

class State:
    def __init__(self):
        self.lock=threading.Lock()
        self.window=None
        self.days=[]
        self.deadline=0
        self.archive_lock=threading.Lock()
    def set(self,window,days):
        with self.lock:
            self.window,self.days=window,days
            self.deadline=time.monotonic()+300 if window else 0
    def get(self):
        with self.lock:
            if time.monotonic()>=self.deadline: return None,[]
            return self.window,list(self.days)

def refresh(helper,token,state):
    obj=api(helper,token)
    start,end=helper.dt(obj["captureFrom"]),helper.dt(obj["captureUntil"])
    if not start<end or not isinstance(obj["days"],list) or any(not re.fullmatch(r"\d{4}-\d{2}-\d{2}",d) for d in obj["days"]):
        raise ValueError("invalid_status")
    state.set((start,end),obj["days"])

def read_local(folder,name,limit,expected=None):
    # Never follow a path from job.json. Work only with generated basenames
    # below the camera's already opened evidence directory.
    fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=folder)
    with os.fdopen(fd,"rb") as f:
        st=os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or not 0<st.st_size<=limit: raise ValueError("file")
        if expected is not None and st.st_size!=expected: raise ValueError("size")
        data=f.read(limit+1)
        if len(data)!=st.st_size or st.st_mtime_ns!=os.fstat(fd).st_mtime_ns: raise ValueError("changed")
        return data

def repair_pins(source,archive,window,total,now):
    """Take only missing originals from the same camera, inside a bounded gap.
    Never write to the Agent. MP4 assembly still requires full v3 validation.
    Called only by the preservation thread, with its existing disk ledger.
    """
    added=count=0
    limited=False
    if not window or not window[0]<now<window[1]: return added,count,limited
    if source.is_symlink() or source.parent.name!="clip-buffer" or not re.fullmatch("[a-zA-Z0-9-]+",source.name):
        return added,count,limited
    flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
    try:
        root=os.open(source.parent.parent/"event-video-evidence",flags)
        try: camera=os.open(source.name,flags,dir_fd=root)
        finally: os.close(root)
    except OSError: return added,count,limited
    try:
        for name in sorted(os.listdir(camera)):
            if not re.fullmatch(r"[a-zA-Z0-9-]+\.pinning",name): continue
            try:
                fd=os.open(name,flags,dir_fd=camera)
                try:
                    job=json.loads(read_local(fd,"manifest.json",512*1024))
                    if job["version"]!=1 or job["eventId"]+".pinning"!=name: continue
                    for item in job["segments"]:
                        key=item["name"]
                        if not re.fullmatch(r"[0-9]{13}-[0-9]{6}\.ts",key) or item["file"]!=key: continue
                        target=archive/key
                        if target.exists() or target.is_symlink(): continue
                        stamp=item["modifiedAt"]/1000
                        if not max(window[0]+10,now-RETENTION)<=stamp<=min(window[1],now-15): continue
                        run=key[:13]; index=int(key[14:20])
                        if not bounded_hole(archive,run,index,stamp): continue
                        size=item["bytes"]
                        if type(size)!=int or not 752<=size<=4*1024**2: continue
                        if total+added+size>MAX_BYTES or shutil.disk_usage(archive).free-size<MIN_FREE:
                            return added,count,True
                        try: data=read_local(fd,key,4*1024**2,size)
                        except (OSError,ValueError): continue
                        if size%188 or any(b!=0x47 for b in data[::188]): continue
                        tmp=None
                        try:
                            with tempfile.NamedTemporaryFile(dir=archive,prefix=".copy-",delete=False) as out:
                                tmp=pathlib.Path(out.name)
                                out.write(data); out.flush(); os.fsync(out.fileno())
                            os.utime(tmp,(stamp,stamp))
                            os.link(tmp,target)
                            added+=size; count+=1
                        finally:
                            if tmp is not None: tmp.unlink(missing_ok=True)
                        if count>=32: return added,count,limited
                finally: os.close(fd)
            except (OSError,TypeError,KeyError,ValueError,OverflowError,RecursionError): continue
    finally: os.close(camera)
    return added,count,limited

def bounded_hole(archive,run,index,stamp):
    for step in (-1,1):
        for distance in range(1,17):
            neighbor=archive/f"{run}-{index+step*distance:06d}.ts"
            try: st=neighbor.lstat()
            except FileNotFoundError: continue
            if not stat.S_ISREG(st.st_mode) or not 0<(st.st_mtime-stamp)*step<=10*distance+1.5:
                return False
            if step==-1: left=distance
            elif left+distance>17: return False
            break
        else: return False
    return True


def originals(source,parts,directory,window,now):
    # Only fill a bounded hole bracketed by two archived files from one run.
    # Return all originals or none. Reuse the normal build checks afterwards.
    gaps={}
    for a,b in zip(parts,parts[1:]):
        if a[1]!=b[1] or not 1<=b[2]-a[2]<=17: return []
        for n in range(a[2]+1,b[2]):
            gaps[f"{a[1]}-{n:06d}.ts"]=(a[0],b[0],a[1],n)
    if not gaps or len(gaps)>16 or len(parts)+len(gaps)>100: return []
    source=source.resolve()
    if source.parent.name!="clip-buffer" or not re.fullmatch("[a-zA-Z0-9-]+",source.name): return []
    flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
    found=[]
    try:
        root=os.open(source.parent.parent/"event-video-evidence",flags)
        try: camera=os.open(source.name,flags,dir_fd=root)
        finally: os.close(root)
    except OSError: return []
    try:
        for name in sorted(os.listdir(camera),reverse=True):
            if not re.fullmatch(r"[a-zA-Z0-9-]+\.sources",name): continue
            try:
                folder=os.open(name,flags,dir_fd=camera)
                try:
                    files=set(os.listdir(folder))
                    if not any(f[5:] in gaps for f in files): continue
                    job=json.loads(read_local(folder,"job.json",512*1024))
                    if job["eventId"]+".sources"!=name: continue
                    for index,item in enumerate(job["segments"]):
                        key=item["name"]
                        if key not in gaps: continue
                        filename=f"{index:04d}-{key}"
                        if item["file"]!=filename or filename not in files: continue
                        lo,hi,run,num=gaps[key]
                        t=item["modifiedAt"]/1000
                        if not (lo<t<hi and max(window[0]+10,now-RETENTION)<=t<=min(window[1],now-5)): continue
                        if shutil.disk_usage(directory).free<MIN_FREE+4*1024**2: return []
                        data=read_local(folder,filename,4*1024**2,item["bytes"])
                        target=directory/key
                        with target.open("xb") as out: out.write(data)
                        found.append((t,run,num,target))
                        del gaps[key]
                        if not gaps: return found
                finally: os.close(folder)
            except (OSError,TypeError,ValueError,KeyError,OverflowError,RecursionError): continue
    finally: os.close(camera)
    return []

def build_daily(helper,source,rows,ends,job,directory,details,window):
    try:
        return helper.build(rows,ends,job,directory,diagnostics=details)
    except ValueError as error:
        if str(error)!="archive_discontinuity" or details.get("boundary")!="sequence": raise
        i=max(0,bisect.bisect_right(ends,helper.dt(job["start"]))-1)
        j=bisect.bisect_left(ends,helper.dt(job["end"]))
        parts=rows[i:j+1]
        extra=originals(source,parts,directory,window,time.time())
        if not extra: raise
        merged=sorted(parts+extra)
        details.clear()
        result=helper.build(merged,[r[0] for r in merged],job,directory,diagnostics=details)
        details["originals"]=len(extra)
        return result

def recover(helper,args,token,state):
    retries={}
    while True:
        try:
            window,days=state.get()
            if window and time.time()<window[1]:
                now=time.monotonic()
                retries={k:v for k,v in retries.items() if v>now}
                rows=None
                for day in days:
                    result=api(helper,token,day)
                    jobs=result["jobs"]
                    if not jobs: continue
                    if rows is None:
                        try: rows=helper.inventory(args.archive)
                        except ValueError: rows=[]
                    ends=[r[0] for r in rows]
                    log("DIA",day,"VENDAS",result.get("receipts"),"ELEGIVEIS",result.get("eligible"),"VIDEOS_PRONTOS",result.get("ready"),"PENDENTES",len(jobs))
                    completed=missing=failed=processed=reencoded=media_failed=0
                    reasons=collections.Counter()
                    copy_reasons=collections.Counter()
                    for job in jobs:
                        sale=job["saleId"]
                        if not re.fullmatch(r"[a-fA-F0-9]{24}",sale): raise ValueError("invalid_job")
                        key=(day,sale,job["start"],job["end"])
                        if key in retries: continue
                        if processed>=32: break
                        current,_=state.get()
                        if not current or time.time()>=current[1]: break
                        processed+=1
                        details={}
                        try:
                            with tempfile.TemporaryDirectory(prefix="monitoria-onii-daily-") as td:
                                with state.archive_lock:
                                    out,seconds=build_daily(helper,args.source,rows,ends,job,pathlib.Path(td),details,current)
                                current,_=state.get()
                                if not current or time.time()>=current[1]: break
                                claim=api(helper,token,day,{"action":"claim","saleId":sale})
                                if not claim.get("ready"):
                                    sha,size=helper.upload(claim["signedUrl"],out,args.storage_host)
                                    api(helper,token,day,{"action":"complete","saleId":sale,"claimToken":claim["claimToken"],"sha256":sha,"byteSize":size,"durationSeconds":seconds})
                                completed+=1
                                if details.get("originals"): log("ORIGINAIS_RECUPERADOS",day,details["originals"])
                                if details.get("method")=="reencode_vfr": reencoded+=1
                        except (ValueError,subprocess.CalledProcessError,subprocess.TimeoutExpired,IndexError) as error:
                            reason=helper.failure_reason(error)
                            reasons[reason]+=1
                            if reason=="archive_discontinuity":
                                log("DESCONTINUIDADE",day,"INICIO_UTC",time.strftime("%H%M%S",time.gmtime(helper.dt(job["start"]))),
                                    "TIPO",details.get("boundary","unknown"),"DESVIO_MS",details.get("delta_ms"))
                            if reason in {"empty_archive","missing_end","missing_coverage","archive_discontinuity","clock_drift","window_offset","invalid_segments","invalid_segment_duration"}:
                                missing+=1
                            else: media_failed+=1
                            retries[key]=time.monotonic()+1800
                        except urllib.error.HTTPError as e:
                            failed+=1; retries[key]=time.monotonic()+300
                            log("TRANSFERENCIA_PENDENTE","HTTP",e.code)
                            if e.code in (401,403):
                                state.set(None,[]); break
                            if e.code==429: break
                        except (OSError,RuntimeError):
                            failed+=1; retries[key]=time.monotonic()+300
                        finally:
                            if details.get("copy_failure"): copy_reasons[details["copy_failure"]]+=1
                    if processed: log("RESULTADO",day,"VIDEOS_CONFIRMADOS",completed,"JANELAS_INCOMPLETAS",missing,"FALHAS",failed,
                        "FALHAS_MIDIA",media_failed,"RECODIFICADOS",reencoded,"MOTIVOS",json.dumps(reasons,sort_keys=True),"MOTIVOS_COPIA",json.dumps(copy_reasons,sort_keys=True))
        except urllib.error.HTTPError as e:
            if e.code in (401,403): state.set(None,[])
            log("RECUPERACAO_AGUARDANDO","HTTP",e.code)
        except Exception as e: log("RECUPERACAO_AGUARDANDO",type(e).__name__)
        time.sleep(120)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ("source","archive","key","helper"): p.add_argument("--"+name,required=True,type=pathlib.Path)
    p.add_argument("--storage-host",required=True)
    args=p.parse_args()
    if os.getuid()!=0 or not re.fullmatch(r"[a-z0-9]+\.supabase\.co",args.storage_host): raise ValueError("configuration")
    for path in (args.key,args.helper):
        st=path.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or st.st_mode&0o022: raise ValueError("file_permissions")
    if args.key.stat().st_mode&0o077: raise ValueError("key_permissions")
    token=args.key.read_text().strip()
    if not re.fullmatch(r"[a-f0-9]{64}",token): raise ValueError("invalid_key")
    private_dir(args.archive.parent);private_dir(args.archive)
    if args.source.resolve()==args.archive.resolve() or args.source.resolve() in args.archive.resolve().parents: raise ValueError("paths")
    helper=load_helper(args.helper)
    state=State()
    threading.Thread(target=recover,args=(helper,args,token,state),daemon=True).start()
    next_auth=next_purge=next_report=next_repair=0
    total=count=0
    log("PRESERVACAO_DIARIA_INICIADA","RETENCAO_HORAS",72,"LIMITE_GIB",24,"VERSAO",4)
    while True:
        now=time.time(); tick=time.monotonic()
        if tick>=next_auth:
            next_auth=tick+120
            try: refresh(helper,token,state)
            except urllib.error.HTTPError as e:
                if e.code in (401,403): state.set(None,[])
                log("AUTORIZACAO_AGUARDANDO","HTTP",e.code)
            except Exception as e: log("AUTORIZACAO_AGUARDANDO",type(e).__name__)
        if tick>=next_purge:
            if state.archive_lock.acquire(blocking=False):
                try: total,count=inventory(args.archive,now,purge=True)
                finally: state.archive_lock.release()
                next_purge=tick+600
            else: next_purge=tick+10
        window,_=state.get()
        if window and window[0]<now<window[1]:
            added,new,limited=preserve(args.source,args.archive,window,total,now)
            total+=added;count+=new
            if tick>=next_repair and state.archive_lock.acquire(blocking=False):
                try:
                    current,_=state.get()
                    copied,restored,full=repair_pins(args.source,args.archive,current,total,time.time())
                    total+=copied; count+=restored; limited=limited or full
                    if restored: log("ORIGINAIS_PRESERVADOS",restored,"BYTES",copied)
                    next_repair=tick+120
                finally: state.archive_lock.release()
        else: new=0;limited=False
        if tick>=next_report:
            log("PRESERVACAO", "SEGMENTOS",count,"MiB",round(total/1024**2,2),"AUTORIZADA",bool(window and now<window[1]),"ORIGEM_DISPONIVEL",args.source.is_dir(),"LIMITE_DISCO",limited)
            next_report=tick+60
        time.sleep(10)

if __name__=="__main__":
    try: main()
    except Exception as e:
        log("PRESERVACAO_INTERROMPIDA",type(e).__name__)
        raise SystemExit(1)

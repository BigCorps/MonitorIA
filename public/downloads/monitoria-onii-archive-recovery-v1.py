#!/usr/bin/env python3
"""Scoped historical Onii recovery. Reads the original segments; no credentials in logs."""
import argparse, bisect, datetime, functools, hashlib, json, os, pathlib, re, subprocess, tempfile, time, urllib.error, urllib.parse, urllib.request

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None
OPENER=urllib.request.build_opener(NoRedirect())
API="https://monitoria.cam/api/integrations/onii-recovery"
NAME=re.compile(r"^(\d{13})-(\d+)\.ts$")
def dt(s):
    return datetime.datetime.fromisoformat(s.replace("Z","+00:00")).timestamp()
def api(token, body=None):
    data=None if body is None else json.dumps(body).encode()
    req=urllib.request.Request(API,data=data,headers={"Authorization":"Bearer "+token,"Content-Type":"application/json","Accept":"application/json"})
    with OPENER.open(req,timeout=60) as response:
        obj=json.loads(response.read(1024*1024))
    if obj.get("ok") is not True: raise RuntimeError("api")
    return obj
@functools.lru_cache(maxsize=12000)
def duration(path):
    r=subprocess.run(["ffprobe","-v","error","-show_entries","format=duration","-of","json",str(path)],capture_output=True,timeout=15,check=True)
    value=float(json.loads(r.stdout)["format"]["duration"])
    if not 0.1<=value<=10: raise ValueError("invalid_segment_duration")
    return value
def inventory(root):
    rows=[]
    for f in root.rglob("*.ts"):
        m=NAME.fullmatch(f.name)
        if m and f.is_file() and not f.is_symlink():
            st=f.stat()
            if st.st_size>0:
                rows.append((st.st_mtime,int(m[1]),int(m[2]),f))
    rows.sort()
    if not rows: raise ValueError("empty_archive")
    return rows
def build(rows,ends,job,directory):
    start,end=dt(job["start"]),dt(job["end"])
    i=max(0,bisect.bisect_right(ends,start)-1)
    j=bisect.bisect_left(ends,end)
    if j>=len(rows): raise ValueError("missing_end")
    parts=rows[i:j+1]
    if not parts or len(parts)>100: raise ValueError("invalid_segments")
    # Each adjacent segment must belong to the same continuous FFmpeg session;
    # actual durations and wall-clock timestamps must reconcile.
    durs=[duration(str(p[3])) for p in parts]
    actual_start=parts[0][0]-durs[0]
    if start<actual_start-.3 or end>parts[-1][0]+.3: raise ValueError("missing_coverage")
    for n in range(1,len(parts)):
        a,b=parts[n-1],parts[n]
        if a[1]!=b[1] or b[2]!=a[2]+1 or abs((b[0]-a[0])-durs[n])>1.5:
            raise ValueError("archive_discontinuity")
    if abs(sum(durs)-(parts[-1][0]-actual_start))>3: raise ValueError("clock_drift")
    if not 0<=start-actual_start<=12: raise ValueError("window_offset")
    out=directory/"clip.mp4"
    listing=directory/"concat.txt"
    # Use only generated, validated .ts filenames on the authorized filesystem.
    listing.write_text("".join("file '"+str(p[3]).replace("'","'\\''")+"'\n" for p in parts))
    cmd=["ffmpeg","-hide_banner","-loglevel","error","-nostdin","-y","-xerror","-f","concat","-safe","0","-i",str(listing),
         "-ss",f"{max(0,start-actual_start):.3f}","-t",f"{end-start:.3f}","-map","0:v:0","-c:v","copy","-an","-avoid_negative_ts","make_zero","-movflags","+faststart",str(out)]
    subprocess.run(cmd,capture_output=True,timeout=120,check=True)
    result=subprocess.run(["ffprobe","-v","error","-show_entries","format=duration:stream=codec_name,width,height","-of","json",str(out)],capture_output=True,timeout=20,check=True)
    probe=json.loads(result.stdout); seconds=float(probe["format"]["duration"])
    streams=probe.get("streams",[])
    if not streams or streams[0].get("codec_name") not in ("h264","hevc") or not streams[0].get("width") or not streams[0].get("height"):
        raise ValueError("invalid_video")
    if abs(seconds-(end-start))>3 or not 10000<=out.stat().st_size<=100*1024*1024:
        raise ValueError("incomplete_video")
    return out,seconds
def upload(url,path,host):
    target=urllib.parse.urlsplit(url)
    if target.scheme!="https" or target.hostname!=host or target.port not in (None,443) or not target.path.startswith("/storage/v1/object/upload/sign/pdv-sale-clips/") or target.username or target.password:
        raise ValueError("invalid_storage_target")
    data=path.read_bytes()
    sha=hashlib.sha256(data).hexdigest()
    req=urllib.request.Request(url,data=data,method="PUT",headers={"Content-Type":"video/mp4","x-upsert":"false","Cache-Control":"max-age=3600"})
    try:
        with OPENER.open(req,timeout=180) as response:
            if response.status not in (200,201): raise RuntimeError("upload")
    except urllib.error.HTTPError as e:
        # The immutable object may already have been uploaded before an ACK
        # was interrupted. The backend verifies size, and its recovery worker
        # verifies the original SHA-256 before using any frames.
        if e.code!=409:
            if e.code!=400: raise
            try: detail=json.loads(e.read(4096))
            except (ValueError,OSError): raise e
            if not isinstance(detail,dict) or not any(str(detail.get(k,"")).lower() in ("duplicate","the resource already exists","resource already exists") for k in ("message","error","code")): raise e
    return sha,len(data)
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--archive",required=True,type=pathlib.Path)
    p.add_argument("--key",required=True,type=pathlib.Path)
    p.add_argument("--storage-host",required=True)
    p.add_argument("--limit",type=int,default=0)
    p.add_argument("--dry-run",action="store_true")
    args=p.parse_args()
    if not re.fullmatch(r"[a-z0-9]+\.supabase\.co",args.storage_host): raise ValueError("storage_host")
    if args.key.stat().st_mode&0o077: raise ValueError("insecure_key_permissions")
    token=args.key.read_text().strip()
    if not re.fullmatch(r"[a-f0-9]{64}",token): raise ValueError("invalid_key")
    rows=inventory(args.archive.resolve()); ends=[r[0] for r in rows]
    jobs=api(token)["jobs"]
    print("SEGMENTOS",len(rows),"JANELAS",len(jobs),flush=True)
    ready=missing=failed=0
    for job in jobs[:args.limit or None]:
        if not re.fullmatch(r"[a-fA-F0-9]{24}",job.get("saleId","")): raise ValueError("invalid_job")
        try:
            with tempfile.TemporaryDirectory(prefix="monitoria-onii-") as td:
                out,seconds=build(rows,ends,job,pathlib.Path(td))
                if args.dry_run: ready+=1; print("JANELA_INTEGRA",ready,flush=True); continue
                claim=api(token,{"action":"claim","saleId":job["saleId"]})
                if not claim.get("ready"):
                    sha,size=upload(claim["signedUrl"],out,args.storage_host)
                    api(token,{"action":"complete","saleId":job["saleId"],"claimToken":claim["claimToken"],"sha256":sha,"byteSize":size,"durationSeconds":seconds})
                ready+=1
                print("VIDEO_CONFIRMADO",ready,"bytes",out.stat().st_size,"segundos",round(seconds,2),flush=True)
        except (ValueError,subprocess.CalledProcessError,subprocess.TimeoutExpired):
            missing+=1; print("JANELA_INCOMPLETA",missing,flush=True)
        except urllib.error.HTTPError as e:
            failed+=1; print("TRANSFERENCIA_PENDENTE",failed,"HTTP",e.code,flush=True)
            if e.code in (401,403,429): break
        except (OSError,RuntimeError):
            failed+=1; print("TRANSFERENCIA_PENDENTE",failed,flush=True)
        time.sleep(.2)
    print("RESUMO",json.dumps({"videos":ready,"lacunas":missing,"falhas":failed}),flush=True)
if __name__=="__main__":
    try: main()
    except Exception as e:
        print("OPERACAO_INTERROMPIDA",type(e).__name__,flush=True)
        raise SystemExit(1)

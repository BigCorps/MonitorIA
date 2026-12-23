#!/usr/bin/env python3
"""Scoped historical Onii recovery. Reads the original segments; no credentials in logs."""
import argparse, bisect, datetime, functools, hashlib, json, math, os, pathlib, re, subprocess, tempfile, time, urllib.error, urllib.parse, urllib.request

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
# Only fixed categories are logged; never print subprocess stderr, paths,
# signed URLs, token material or exception messages from external inputs.
FAILURE_REASONS=frozenset({"empty_archive","missing_end","invalid_segments","invalid_segment_duration",
    "missing_coverage","archive_discontinuity","clock_drift","window_offset","invalid_video",
    "incomplete_video","resolution_mismatch","invalid_probe","assembly_failed","assembly_timeout",
    "decode_failed","decode_timeout","invalid_storage_target"})

def failure_reason(error):
    if isinstance(error,ValueError) and str(error) in FAILURE_REASONS: return str(error)
    if isinstance(error,subprocess.CalledProcessError): return "media_command_failed"
    if isinstance(error,subprocess.TimeoutExpired): return "media_command_timeout"
    if isinstance(error,IndexError): return "invalid_segments"
    return "unexpected_media_error"

def probe_video(path):
    result=subprocess.run(["ffprobe","-v","error","-show_entries","format=duration:stream=codec_name,width,height",
        "-of","json",str(path)],capture_output=True,timeout=20,check=True)
    try:
        probe=json.loads(result.stdout); seconds=float(probe["format"]["duration"])
        stream=probe["streams"][0]
        width,height=int(stream["width"]),int(stream["height"])
        if not math.isfinite(seconds) or seconds<=0 or stream["codec_name"] not in ("h264","hevc") or width<=0 or height<=0:
            raise ValueError("invalid_video")
    except (KeyError,TypeError,IndexError,ValueError):
        raise ValueError("invalid_probe") from None
    return seconds,(width,height)

def validate_output(path,expected_duration,expected_size=None):
    seconds,size=probe_video(path)
    if expected_size is not None and size!=expected_size: raise ValueError("resolution_mismatch")
    if abs(seconds-expected_duration)>3 or not 10000<=path.stat().st_size<=100*1024*1024:
        raise ValueError("incomplete_video")
    return seconds

def dense_video(path,expected):
    # TS timestamps reset at each segment. Check only *within* each file.
    p=subprocess.run(["ffprobe","-v","error","-select_streams","v:0","-show_packets",
        "-show_entries","packet=pts_time","-of","json",str(path)],capture_output=True,timeout=15,check=True)
    if p.stderr: return False
    try: pts=sorted(float(packet["pts_time"]) for packet in json.loads(p.stdout)["packets"])
    except (KeyError,TypeError,ValueError): return False
    return (len(pts)>=3 and all(math.isfinite(x) for x in pts)
            and all(0<b-a<=.25 for a,b in zip(pts,pts[1:]))
            and abs(pts[-1]-pts[0]-expected)<=.25)


def continuity(parts,durs,start,end,diagnostics):
    # The predecessor is only keyframe preroll. Never discard a segment
    # intersecting the requested window or move either fiscal boundary.
    def note(kind,delta):
        if diagnostics is not None:
            diagnostics["boundary"]=kind
            diagnostics["delta_ms"]=round(delta*1000)
    def edge(n):
        a,b=parts[n-1],parts[n]
        delta=b[0]-a[0]-durs[n]
        if a[1]!=b[1]: return "session",delta
        if b[2]!=a[2]+1: return "sequence",delta
        if abs(delta)>1.5: return "clock",delta
        return None,delta
    if len(parts)>1 and parts[0][0]<=start and parts[1][0]-durs[1]<=start and edge(1)[0]:
        parts,durs=parts[1:],durs[1:]
        if diagnostics is not None: diagnostics["preroll_removed"]=True
    actual_start=parts[0][0]-durs[0]
    if start<actual_start-.3 or end>parts[-1][0]+.3: raise ValueError("missing_coverage")
    paired=None
    for n in range(1,len(parts)):
        if n==paired: continue
        kind,delta=edge(n)
        # One late close followed immediately by catch-up. Require both
        # sequence edges, two dense streams, inner boundaries and agreement
        # between the wall and media clocks. No cross-session PTS inference.
        if (kind=="clock" and paired is None and 1.5<delta<=3 and n+1<len(parts)
                and parts[n-1][0]>=start and parts[n+1][0]<=end
                and edge(n+1)[0] in (None,"clock") and abs(delta+edge(n+1)[1])<=.20
                and abs(sum(durs)-(parts[-1][0]-actual_start))<=.50
                and all(dense_video(parts[k][3],durs[k]) for k in (n,n+1))):
            paired=n+1
            if diagnostics is not None: diagnostics["paired_close"]=True
            continue
        if kind:
            note(kind,delta)
            raise ValueError("archive_discontinuity")
    if abs(sum(durs)-(parts[-1][0]-actual_start))>3: raise ValueError("clock_drift")
    if not 0<=start-actual_start<=12: raise ValueError("window_offset")
    return parts,actual_start

def build(rows,ends,job,directory,diagnostics=None):
    start,end=dt(job["start"]),dt(job["end"])
    i=max(0,bisect.bisect_right(ends,start)-1)
    j=bisect.bisect_left(ends,end)
    if j>=len(rows): raise ValueError("missing_end")
    parts=rows[i:j+1]
    if not parts or len(parts)>100: raise ValueError("invalid_segments")
    # Each adjacent segment must belong to the same continuous FFmpeg session;
    # actual durations and wall-clock timestamps must reconcile.
    durs=[duration(str(p[3])) for p in parts]
    parts,actual_start=continuity(parts,durs,start,end,diagnostics)
    out=directory/"clip.mp4"
    listing=directory/"concat.txt"
    # Use only generated, validated .ts filenames on the authorized filesystem.
    listing.write_text("".join("file '"+str(p[3]).replace("'","'\\''")+"'\n" for p in parts))
    cmd=["ffmpeg","-hide_banner","-loglevel","error","-nostdin","-y","-xerror","-f","concat","-safe","0","-i",str(listing),
         "-ss",f"{max(0,start-actual_start):.3f}","-t",f"{end-start:.3f}","-map","0:v:0","-c:v","copy","-an","-avoid_negative_ts","make_zero","-movflags","+faststart",str(out)]
    # Keep the original zero-reencode fast path. Fallback is reachable only
    # after the original segment sequence, wall-clock and coverage checks pass.
    try:
        subprocess.run(cmd,capture_output=True,timeout=120,check=True)
        seconds=validate_output(out,end-start)
        if diagnostics is not None: diagnostics["method"]="copy"
        return out,seconds
    except (ValueError,subprocess.CalledProcessError,subprocess.TimeoutExpired) as error:
        if diagnostics is not None: diagnostics["copy_failure"]=failure_reason(error)
    # Accurate trim by decoding, not by fabricating frames or stretching time.
    # VFR drops conflicting timestamp slots rather than duplicating frames.
    # The encoder timebase and disabled B frames address duplicate DTS seen
    # on the real Onii clip; only this fallback uses two encoder threads.
    _,source_size=probe_video(parts[0][3])
    alternate=directory/"reencoded.mp4"
    fallback=cmd.copy()
    idx=fallback.index("-c:v")
    fallback[idx:idx+2]=["-c:v","libx264","-preset","veryfast","-crf","20",
        "-threads","2","-bf","0","-enc_time_base","1:90000","-fps_mode","vfr"]
    fallback[-1]=str(alternate)
    try:
        subprocess.run(fallback,capture_output=True,timeout=240,check=True)
    except subprocess.CalledProcessError:
        raise ValueError("assembly_failed") from None
    except subprocess.TimeoutExpired:
        raise ValueError("assembly_timeout") from None
    seconds=validate_output(alternate,end-start,source_size)
    try:
        subprocess.run(["ffmpeg","-v","error","-xerror","-nostdin","-threads","1","-i",str(alternate),
            "-map","0:v:0","-f","null","-"],capture_output=True,timeout=180,check=True)
    except subprocess.CalledProcessError:
        raise ValueError("decode_failed") from None
    except subprocess.TimeoutExpired:
        raise ValueError("decode_timeout") from None
    if diagnostics is not None: diagnostics["method"]="reencode_vfr"
    return alternate,seconds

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

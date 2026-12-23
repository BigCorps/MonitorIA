"""Install a verified pair for the existing Onii daily service, or roll back."""
import hashlib,os,pathlib,re,stat,subprocess,sys,tempfile,time
P=pathlib.Path
UNIT="monitoria-onii-daily.service"
DAILY="monitoria-onii-daily-v4.py"
HELPER="monitoria-onii-archive-recovery-v3.py"
BEFORE=('90865cebc4fb7da8adeb4bbfa34b16027ab74d9e7bafc852b0f61081f55a42b7',"03932c6793ac7a776c7edd6abeb5c3450b8df259f02434eba1aad45e8db222e9")
AFTER=('5f132e6faf35048764da56d16213d385d1f457b2f5340d49338bd0c42b7b7bd9',BEFORE[1])

def check(ok):
    if not ok: raise RuntimeError("verificacao")
def ctl(*args):
    return subprocess.check_output(["systemctl",*args],text=True,timeout=45).strip()
def pid():
    return int(ctl("show","-p","MainPID","--value",UNIT))
def verified(p,digest):
    s=p.lstat()
    check(s.st_uid==0 and stat.S_ISREG(s.st_mode) and not s.st_mode&0o022)
    data=p.read_bytes()
    check(hashlib.sha256(data).hexdigest()==digest)
    compile(data,"onii","exec")
    return data
def replace(p,data,mode):
    with tempfile.NamedTemporaryFile(dir=p.parent,delete=False) as f:
        f.write(data)
        os.fchmod(f.fileno(),mode)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name,p)
def restart():
    ctl("restart",UNIT)
    first=pid()
    time.sleep(5)
    check(first>1 and first==pid() and ctl("is-active",UNIT)=="active")
def main():
    check(os.getuid()==0 and sys.argv[1:] in (["apply"],["rollback"]))
    undo=sys.argv[1]=="rollback"
    here=P(__file__).resolve().parent
    current=pid()
    check(current>1)
    args=P(f"/proc/{current}/cmdline").read_bytes().decode().strip("\0").split("\0")
    daily=P(next(a for a in args[1:] if a.startswith("/")))
    helper=P(args[args.index("--helper")+1] if "--helper" in args else
             next(a.split("=",1)[1] for a in args if a.startswith("--helper=")))
    paths=(daily,helper)
    check(daily!=helper)
    for p in paths:
        check(p==p.resolve())
        for parent in p.parents:
            check(parent.stat().st_uid==0 and not parent.stat().st_mode&0o022)
    backups=[p.with_name(p.name+".orig-v3") for p in paths]
    old,new=(AFTER,BEFORE) if undo else (BEFORE,AFTER)
    originals=[verified(p,d) for p,d in zip(paths,old)]
    sources=backups if undo else (here/DAILY,helper)
    data=[verified(p,d) for p,d in zip(sources,new)]
    if not undo:
        for p,b,d in zip(backups,originals,old):
            if not p.exists(): replace(p,b,0o600)
            verified(p,d)
    modes=[stat.S_IMODE(p.stat().st_mode) for p in paths]
    check(pid()==current)
    try:
        replace(daily,data[0],modes[0])
        restart()
    except BaseException:
        replace(daily,originals[0],modes[0])
        restart()
        print("VERSAO_ANTERIOR_RESTAURADA")
        raise
    print("ONII_ATIVO",3 if undo else 4)
if __name__=="__main__":
    try: main()
    except Exception as e: sys.exit("INTERROMPIDO "+type(e).__name__)

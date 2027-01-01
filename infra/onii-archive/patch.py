"""Pure, fail-closed transformation of reviewed Onii V4 for the 30h pilot only."""
import hashlib
from pathlib import Path

BASE = '5f132e6faf35048764da56d16213d385d1f457b2f5340d49338bd0c42b7b7bd9'


def _wire_scans(src):
    def once(old, new):
        nonlocal src
        if src.count(old) != 1:
            raise ValueError("unexpected_scan")
        src = src.replace(old, new)
    once("def copy_segment(source,target,expected):",
         "def copy_segment(source,target,expected,capture=None,auth=None):")
    once("            before=os.fstat(stream.fileno())","""            before=os.fstat(stream.fileno())
            if capture and not capture.scan_valid(source,before): return False""")
    once("                shutil.copyfileobj(stream,out)", """                if capture:
                    data=stream.read(before.st_size+1)
                    if len(data)!=before.st_size or data[::188]!=b'\\x47'*(len(data)//188): return False
                    out.write(data)
                else: shutil.copyfileobj(stream,out)""")
    once("            try: os.link(tmp,target)", """            try:
                if capture is None: os.link(tmp,target)
                elif not capture.publish(tmp,target,auth,before.st_mtime): return False""")
    once("def preserve(source,archive,window,total,now,held=()):", """def preserve(source,archive,window,total,now,held=(),capture=None):
    auth = capture._authorization() if capture else None
    if capture and (not auth or auth[0]!=window): return 0,0,False""")
    once("if copy_segment(file,target,st):", "if copy_segment(file,target,st,capture,auth):")
    once("def repair_pins(source,archive,window,total,now):",
         "def repair_pins(source,archive,window,total,now,capture=None):")
    once("    added=count=0\n    limited=False\n    if not window", """    auth = capture._authorization() if capture else None
    if capture and (not auth or auth[0]!=window): return 0,0,False
    added=count=0
    limited=False
    if not window""")
    once("                            os.link(tmp,target)", """                            if capture is None: os.link(tmp,target)
                            elif not capture.publish(tmp,target,auth,stamp): return added,count,limited""")
    return src


def patch_v4(src, early_code, since=None):
    """Create an opt-in 30-hour build. Never change the deployed or public V4."""
    if hashlib.sha256(src.encode()).hexdigest() != BASE:
        raise ValueError("unexpected_v4")
    if since is not None and (type(since) is not int or not 0 < since < 10**10):
        raise ValueError("invalid_marker")
    guarded = Path(__file__).with_name("guarded_sources.py").read_text(encoding="utf-8")
    if guarded.count("def repair_sources(")!=1:
        raise ValueError("unexpected_sources_module")
    src = src.replace("def originals(", guarded.rstrip()+"\n\n\ndef originals(")
    if early_code.count('def start_early_capture(source, archive, state):') != 1:
        raise ValueError('unexpected_capture_module')
    src = src.replace('RETENTION=72*3600', 'RETENTION=30*3600')
    src = src.replace('"RETENCAO_HORAS",72,', '"RETENCAO_HORAS",30,')
    if since is not None:
        src = src.replace('"RETENCAO_HORAS",30,', '"RETENCAO_HORAS",30,"DESDE_UTC",'+str(since)+',')
    src = src.replace('            self.window,self.days=window,days', '''            if self.window != window or time.monotonic() >= self.deadline:
                self.capture_epoch = getattr(self, "capture_epoch", 0) + 1
            self.window,self.days=window,days''')
    src = src.replace('def preserve(source,archive,window,total,now):',
                      'def preserve(source,archive,window,total,now,held=()):')
    src = src.replace('            if not NAME.fullmatch(name): continue',
                      '            if name in held or not NAME.fullmatch(name): continue')
    src = src.replace('    state=State()\n', '''    state=State()
    capture=start_early_capture(args.source,args.archive,state)
''')
    src = src.replace('    total=count=0\n    log("PRESERVACAO_DIARIA_INICIADA"', '    log("PRESERVACAO_DIARIA_INICIADA"')
    src = src.replace('                try: total,count=inventory(args.archive,now,purge=True)', '''                try:
                    with capture.guard:
                        capture.total,capture.count=inventory(args.archive,time.time(),purge=True)''')
    src = src.replace('''            added,new,limited=preserve(args.source,args.archive,window,total,now)
            total+=added;count+=new''', '''            with capture.guard:
                added,new,limited=preserve(args.source,args.archive,window,capture.total,time.time(),capture.pending,capture)
                capture.total+=added;capture.count+=new
            if state.archive_lock.acquire(blocking=False):
                try:
                    with capture.guard:
                        current,_=state.get()
                        delta,rescued,full=repair_sources(args.source,args.archive,current,capture.total,time.time(),capture)
                        capture.total+=delta;capture.count+=rescued;limited=limited or full
                        if rescued:log('ORIGINAIS_SOURCES',rescued,'BYTES',delta)
                finally:state.archive_lock.release()''')
    src = src.replace('''                    copied,restored,full=repair_pins(args.source,args.archive,current,total,time.time())
                    total+=copied; count+=restored; limited=limited or full''', '''                    with capture.guard:
                        copied,restored,full=repair_pins(args.source,args.archive,current,capture.total,time.time(),capture)
                        capture.total+=copied; capture.count+=restored; limited=limited or full''')
    src = src.replace('            log("PRESERVACAO", "SEGMENTOS"', '''            with capture.guard:
                total,count=capture.total,capture.count
                limited=limited or capture.limited
                capture.limited=False
            log("CAPTURA_ANTECIPADA",json.dumps(capture.snapshot(),sort_keys=True))
            log("PRESERVACAO", "SEGMENTOS"''')
    if src.count('with capture.guard:') != 5 or src.count('name in held') != 1:
        raise ValueError('unexpected_control_flow')
    src = _wire_scans(src)
    src = src.replace('def main():', early_code.rstrip() + '\n\n\ndef main():')
    compile(src, 'onii-early', 'exec')
    return src

def render(since=None):
    here = Path(__file__).resolve().parent
    base = here.parents[1] / "public/downloads/monitoria-onii-daily-v4.py"
    return patch_v4(base.read_text(encoding='utf-8'), (here/'early_capture.py').read_text(encoding='utf-8'), since)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description="Render a separate 30-hour pilot artifact")
    parser.add_argument('output', type=Path)
    parser.add_argument('--since-utc', type=int, default=None)
    args = parser.parse_args()
    data = render(args.since_utc).encode()
    with args.output.open('xb') as out:
        out.write(data)
    print(hashlib.sha256(data).hexdigest())

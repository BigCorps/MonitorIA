"""Optional end-to-end with a reviewed PR #438 generated source artifact.

Set MONITORIA_TEST_ONII_V5 and MONITORIA_TEST_ONII_V5_SHA256. No deployment,
network, production recording or actual server credentials are used.
"""
import hashlib
import os
from pathlib import Path
import tempfile
import time
import types
import unittest
from urllib.error import HTTPError
from onii_v5_adapter import FiscalStatusBridge, render
from test_private_capture import SCOPE, MAX_MS

@unittest.skipUnless(os.environ.get("MONITORIA_TEST_ONII_V5"),"requires reviewed PR #438 build")
class ActualObserver(unittest.TestCase):
    def module(self):
        code=Path(os.environ["MONITORIA_TEST_ONII_V5"]).read_text()
        sha=os.environ["MONITORIA_TEST_ONII_V5_SHA256"]
        self.assertEqual(hashlib.sha256(code.encode()).hexdigest(),sha)
        module=types.ModuleType("onii_v5_synthetic")
        exec(compile(render(code,sha),"synthetic","exec"),module.__dict__)
        return module

    def test_rendered_v5_preserves_evicted_fd_and_recovers(self):
        module=self.module()
        module.MIN_FREE=0 # synthetic sandbox, production retains 20 GiB
        with tempfile.TemporaryDirectory() as dirname:
            root=Path(dirname);scope=dict(SCOPE,purpose="onii")
            source=root/"clip-buffer"/scope["cameraId"];source.mkdir(parents=True,mode=0o700)
            archive=root/"archive";archive.mkdir(mode=0o700)
            state=module.State()
            base=time.time_ns()//1_000_000
            clocks=[base-60000,1000]
            bridge=FiscalStatusBridge(scope,state,lambda:clocks[0],lambda:clocks[1])
            state.continuity=bridge
            def now():
                prev=clocks[0]
                clocks[0]=time.time_ns()//1_000_000
                clocks[1]+=clocks[0]-prev
            def status():
                issue=clocks[0];start=base-120000;end=base+4*MAX_MS
                return dict(ok=True,days=[],captureFrom=start/1000,captureUntil=end/1000,
                    privateCaptureLease=dict(schemaVersion=1,capability="private_capture_only",
                       scope=scope,issuedAtMs=issue,expiresAtMs=issue+MAX_MS,
                       captureFromMs=start,captureUntilMs=end))
            def fail():
                raise HTTPError("https://example.invalid",503,"",{},None)
            bridge.refresh(status,float);now()
            with self.assertRaises(HTTPError):bridge.refresh(fail,float)
            self.assertTrue(bridge.watch())
            observer=module.start_early_capture(source,archive,state)
            def wait_for(predicate):
                stop=time.monotonic()+4
                while time.monotonic()<stop:
                    now()
                    if predicate():return
                    time.sleep(.02)
                self.fail("observer timeout: "+str(observer.counters))
            try:
                self.assertTrue(observer.ready.wait(3))
                now()
                name=f"{base-10000:013d}-000001.ts"
                path=source/name;data=(b"G"+b"0"*187)*16
                with path.open("wb") as writer:
                    wait_for(lambda:name in observer.pending)
                    writer.write(data);writer.flush()
                    path.unlink()
                    now()
                wait_for(lambda:observer.counters["private_preserved"]==1)
                self.assertFalse((archive/name).exists())
                self.assertEqual(observer.used(),len(data))
                now();bridge.refresh(status,float)
                with state.archive_lock,observer.guard:
                    bridge.maintain(observer,promote=True)
                self.assertEqual((archive/name).read_bytes(),data)
                self.assertEqual((observer.count,observer.total,observer.used()),(1,len(data),len(data)))
            finally:
                observer.stop()
                bridge.control.close()

    def test_known_outage_blocks_new_recovery_work(self):
        for drop_at in ("get","claim","upload"):
            with self.subTest(drop_at=drop_at),tempfile.TemporaryDirectory() as dirname:
                module=self.module()
                state=module.State();state.continuity=object()
                now=time.time()
                state.set((now-60,now+60),["2026-12-24","2026-12-25"])
                calls=[]
                root=Path(dirname);source=root/"buffer";archive=root/"archive"
                source.mkdir();archive.mkdir()
                args=types.SimpleNamespace(source=source,archive=archive,storage_host="example.invalid")
                class StopLoop(BaseException): pass
                module.time=types.SimpleNamespace(time=time.time,monotonic=time.monotonic,
                    sleep=lambda _: (_ for _ in ()).throw(StopLoop()))
                def api(helper,token,day=None,body=None):
                    kind=body["action"] if body else "get"
                    calls.append(kind)
                    if kind==drop_at:state.set(None,[])
                    if kind=="get":return dict(jobs=[dict(saleId="a"*24,start=1,end=2)])
                    if kind=="claim":return dict(ready=False,signedUrl="fake",claimToken="fake")
                    raise AssertionError("unexpected request")
                def upload(*args):
                    calls.append("upload")
                    if drop_at=="upload":state.set(None,[])
                    return "fake",10
                import re
                helper=types.SimpleNamespace(NAME=re.compile(r"(\d{13})-(\d+)\.ts"),upload=upload)
                module.api=api
                def build(*args):
                    calls.append("build")
                    return root/"fake.mp4",1
                module.build_daily=build
                with self.assertRaises(StopLoop):module.recover(helper,args,"fixture",state)
                expected={"get":["get"],"claim":["get","build","claim"],
                    "upload":["get","build","claim","upload"]}[drop_at]
                self.assertEqual(calls,expected)

if __name__=="__main__":unittest.main()

"""Contract tests for the real status/observer adapter, no network or camera."""
import os
from pathlib import Path
import ssl
import tempfile
from types import SimpleNamespace
import unittest
from urllib.error import HTTPError, URLError
from onii_v5_adapter import FiscalStatusBridge, failure_status, render, normal_inventory
from test_private_capture import SCOPE, NOW, MAX_MS

class State:
    def __init__(self):
        self.window, self.days = None, []
    def get(self):
        return self.window, self.days
    def set(self, window, days):
        self.window, self.days = window, days

class AdapterTest(unittest.TestCase):
    def setUp(self):
        self.scope=dict(SCOPE,purpose="onii")
        self.state=State()
        self.wall=NOW;self.mono=1000
        self.bridge=FiscalStatusBridge(self.scope,self.state,lambda:self.wall,lambda:self.mono)
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.source=self.root/"clip-buffer"/self.scope["cameraId"]
        self.source.mkdir(parents=True,mode=0o700)
        self.archive=self.root/"archive";self.archive.mkdir(mode=0o700)
        from collections import Counter
        self.obs=SimpleNamespace(total=0,count=0,max_bytes=24*1024**3,min_free=0,counters=Counter())
        self.bridge.attach(self.source,self.archive,self.obs)
        self.addCleanup(self.bridge.control.close)
    def step(self,ms):
        self.wall+=ms;self.mono+=ms
    def reply(self,grant=True):
        start=NOW-100_000;end=NOW+4*MAX_MS
        obj=dict(ok=True,days=["2026-12-24"],captureFrom=start/1000,captureUntil=end/1000)
        if grant:
            obj["privateCaptureLease"]=dict(schemaVersion=1,capability="private_capture_only",
                    scope=self.scope,issuedAtMs=self.wall,expiresAtMs=self.wall+MAX_MS,
                    captureFromMs=start,captureUntilMs=end)
        return obj
    def refresh(self,obj=None):
        self.bridge.refresh(lambda:self.reply() if obj is None else obj,float)
    def fail(self,exc):
        def request():
            raise exc
        with self.assertRaises(type(exc)):
            self.bridge.refresh(request,float)
    def http(self,status):
        return HTTPError("https://example.invalid",status,"",{},None)
    def segment(self,idx=1):
        name=f"{NOW-60000:013d}-{idx:06d}.ts";p=self.source/name
        data=(b"G"+b"0"*187)*12;p.write_bytes(data)
        os.utime(p,ns=(self.wall*1000000,self.wall*1000000))
        fd=os.open(p,os.O_RDONLY);self.addCleanup(os.close,fd)
        return name,p,fd,data
    def test_closed_during_503_only_promotes_after_online(self):
        self.refresh();self.step(60000);self.fail(self.http(503))
        self.assertEqual(self.state.get(),(None,[]))
        self.assertTrue(self.bridge.watch())
        name,path,fd,data=self.segment();path.unlink()
        self.assertEqual(self.bridge.closed(name,fd,self.wall-2000),"preserved")
        self.assertEqual(self.bridge.quarantined_bytes(),len(data))
        self.bridge.maintain(self.obs,promote=True)
        self.assertFalse((self.archive/name).exists())
        self.step(1000);self.refresh();self.bridge.maintain(self.obs,promote=True)
        self.assertEqual((self.archive/name).read_bytes(),data)
        self.assertEqual((self.obs.count,self.obs.total,self.bridge.quarantined_bytes()),(1,len(data),0))
    def test_denial_does_not_promote(self):
        self.refresh();self.step(60000);self.fail(self.http(503))
        name,_,fd,data=self.segment()
        self.assertEqual(self.bridge.closed(name,fd,self.wall-2000),"preserved")
        self.fail(self.http(401));self.step(1000);self.refresh();self.bridge.maintain(self.obs,promote=True)
        self.assertFalse((self.archive/name).exists());self.assertEqual(self.bridge.quarantined_bytes(),len(data))
    def test_missing_grant_and_rate_limit_do_not_enable(self):
        self.refresh(self.reply(False));self.step(60000);self.fail(self.http(503));self.assertFalse(self.bridge.watch())
        self.refresh();self.step(60000);self.fail(self.http(429));self.assertFalse(self.bridge.watch())
    def test_mismatch_time_bounds_clears_permit(self):
        obj=self.reply();obj["privateCaptureLease"]["captureUntilMs"]-=100
        self.refresh(obj);self.step(60000);self.fail(self.http(503));self.assertFalse(self.bridge.watch())
    def test_recovery_denial_invalidates_inflight_status(self):
        self.refresh();self.step(60000)
        def request():
            self.bridge.recovery_denied()
            return self.reply()
        self.bridge.refresh(request,float)
        self.assertEqual(self.state.get(),(None,[]))
        self.fail(self.http(503));self.assertFalse(self.bridge.watch())

    def test_timeout_and_tls(self):
        self.refresh();self.step(60000);self.fail(URLError(TimeoutError()));self.assertTrue(self.bridge.watch())
        self.fail(URLError(ssl.SSLCertVerificationError()));self.assertFalse(self.bridge.watch())
    def test_accounting_uncertainty_is_fail_closed(self):
        self.refresh();self.bridge.control.store.rotate=lambda: (_ for _ in ()).throw(ValueError("bad"))
        self.bridge.maintain(self.obs)
        self.assertEqual(self.bridge.quarantined_bytes(),self.obs.max_bytes)
        self.assertFalse(self.bridge.enabled)
        self.assertEqual(self.obs.counters["private_accounting_error"],1)
    def test_render_rejects_unknown_and_wrong_hash(self):
        import hashlib
        src="not a recorder"
        with self.assertRaises(ValueError):render(src,"0"*64)
        with self.assertRaises(ValueError):render(src,hashlib.sha256(src.encode()).hexdigest())
    def test_inventory_never_enters_private_subdir(self):
        import re
        helper=SimpleNamespace(NAME=re.compile(r"(\d{13})-(\d+)\.ts"))
        name=f"{NOW:013d}-000001.ts"
        q=self.archive/".offline-capture"
        (q/name).write_bytes(b"private")
        with self.assertRaisesRegex(ValueError,"empty_archive"):
            normal_inventory(helper,self.archive)
        (self.archive/name).write_bytes(b"normal")
        self.assertEqual([r[3] for r in normal_inventory(helper,self.archive)],[self.archive/name])

    def test_classifier_no_broad_url_error(self):
        self.assertEqual(failure_status(URLError("malformed")),"unknown")
        self.assertEqual(failure_status(URLError(ConnectionResetError())),"network_unavailable")
        self.assertEqual(failure_status(self.http(401)),401)

if __name__=="__main__":unittest.main()

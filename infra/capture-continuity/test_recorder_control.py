import os
from pathlib import Path
import tempfile
import unittest
from recorder_control import RecorderControl
from test_private_capture import SCOPE, NOW, MAX_MS

class TestBothRecorders(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.archive=self.root/"archive";self.archive.mkdir(mode=0o700)
        self.source=self.root/"clip-buffer"/SCOPE["cameraId"];self.source.mkdir(parents=True,mode=0o700)
        self.wall=NOW;self.mono=10_000;self.online=True;self.total=0

    def step(self,ms):
        self.wall+=ms;self.mono+=ms

    def grant(self,scope):
        return dict(schemaVersion=1,capability="private_capture_only",scope=scope,issuedAtMs=self.wall,
                    expiresAtMs=self.wall+MAX_MS,captureFromMs=NOW-100_000,captureUntilMs=self.wall+MAX_MS)

    def controller(self,purpose):
        scope=dict(SCOPE,purpose=purpose)
        c=RecorderControl(scope,lambda:self.online,lambda:self.wall,lambda:self.mono)
        c.attach(self.archive,self.source,lambda:self.total,32*1024*1024,0)
        self.addCleanup(c.close)
        return c,scope

    def success(self,c,scope,sequence=1):
        self.step(10)
        if scope["purpose"]=="onii":
            self.assertTrue(c.success(c.begin(),self.grant(scope),scope))
        else:
            self.assertTrue(c.relay(dict(schemaVersion=1,scope=scope,sequence=sequence,outcome="online",
                                        requestWallMs=self.wall,grant=self.grant(scope))))
        self.online=True

    def fail(self,c,scope,status=503,sequence=2):
        if scope["purpose"]=="onii":c.failure(c.begin(),status)
        else:c.relay(dict(schemaVersion=1,scope=scope,sequence=sequence,outcome="failure",status=status))
        self.online=False

    def segment(self,index=1):
        name=f"{NOW-60_000:013d}-{index:06d}.ts"
        path=self.source/name;data=(b"G"+b"x"*187)*8;path.write_bytes(data)
        os.utime(path,ns=(self.wall*1_000_000,self.wall*1_000_000))
        fd=os.open(path,os.O_RDONLY);self.addCleanup(os.close,fd)
        return name,path,fd,data

    def exercise(self,purpose):
        c,scope=self.controller(purpose);self.success(c,scope);self.step(60_000)
        self.fail(c,scope);self.assertTrue(c.watch_offline())
        name,path,fd,data=self.segment()
        path.unlink() # inotify held original survives Agent rotation
        self.assertEqual(c.closed(name,fd,self.wall-2_000),"preserved")
        self.assertFalse((self.archive/name).exists());self.assertEqual(c.promote(),(0,0))
        self.step(1000);self.success(c,scope,3)
        self.assertEqual(c.promote(),(1,len(data)));self.assertEqual((self.archive/name).read_bytes(),data)
        self.assertEqual(c.promote(),(0,0))
        self.assertEqual((self.archive/name).stat().st_nlink,1)

    def test_fiscal_and_ordinary_same_quarantine_path(self):
        self.exercise("onii")

    def test_ordinary_authenticated_relay_path(self):
        self.exercise("ordinary")

    def test_revocation_prevents_later_promotion_and_replay(self):
        c,scope=self.controller("ordinary");self.success(c,scope);self.step(60_000);self.fail(c,scope)
        name,path,fd,data=self.segment();self.assertEqual(c.closed(name,fd,self.wall-2000),"preserved")
        self.fail(c,scope,403,3);self.step(1000);self.success(c,scope,4)
        self.assertEqual(c.promote(),(0,0));self.assertFalse((self.archive/name).exists())

    def test_blocked_entry_does_not_starve_next_batch(self):
        c,scope=self.controller("onii");self.success(c,scope);self.step(60_000);self.fail(c,scope)
        name,path,fd,data=self.segment();self.assertEqual(c.closed(name,fd,self.wall-2000),"preserved")
        name2,path2,fd2,data2=self.segment(2);self.assertEqual(c.closed(name2,fd2,self.wall-2000),"preserved")
        (self.archive/name).write_bytes(b"existing")
        self.step(1000);self.success(c,scope)
        self.assertEqual(c.store.promote(limit=1),(0,0))
        self.assertEqual(c.store.promote(limit=1),(1,len(data2)))
        self.assertEqual((self.archive/name).read_bytes(),b"existing")

    def test_restart_does_not_restore_orphans(self):
        c,scope=self.controller("onii");self.success(c,scope);self.step(60_000);self.fail(c,scope)
        name,path,fd,data=self.segment();self.assertEqual(c.closed(name,fd,self.wall-2000),"preserved")
        c.close();n,scope=self.controller("onii");self.step(1000);self.success(n,scope)
        self.assertEqual(n.store.bytes,len(data));self.assertEqual(n.promote(),(0,0))
        self.step(30*3600*1000+1000);n.store.rotate();self.assertEqual(n.store.bytes,0)

    def test_quota_and_bad_source_never_publish(self):
        c,scope=self.controller("onii");self.success(c,scope);self.step(60_000);self.fail(c,scope)
        self.total=c.store.max_bytes
        name,path,fd,data=self.segment()
        self.assertEqual(c.closed(name,fd,self.wall-2000),"limited")
        self.total=0
        path.write_bytes(b"bad")
        self.assertEqual(c.closed(name,fd,self.wall-2000),"invalid")
        self.assertFalse((self.archive/name).exists())

    def test_no_fresh_relay_on_start_and_camera_mismatch(self):
        c,scope=self.controller("ordinary")
        self.fail(c,scope);self.assertFalse(c.watch_offline())
        self.assertFalse(c.relay(dict(schemaVersion=1,scope=dict(scope,cameraId=scope["agentId"]),sequence=3,outcome="online")))

    def test_deadline_119_and_121_minutes(self):
        c,scope=self.controller("onii");self.success(c,scope);self.step(119*60_000);self.fail(c,scope)
        self.assertTrue(c.watch_offline())
        name,path,fd,data=self.segment();self.assertEqual(c.closed(name,fd,self.wall-2000),"preserved")
        self.step(2*60_000);self.assertFalse(c.watch_offline())
        other,_,fd2,_=self.segment(2);self.assertEqual(c.closed(other,fd2,self.wall-2000),"denied")
        self.success(c,scope)
        self.assertEqual(c.promote(),(1,len(data)))
        self.assertFalse((self.archive/other).exists())

    def test_delayed_relay_success_cannot_reopen_denial(self):
        c,scope=self.controller("ordinary");self.success(c,scope);self.step(10_000)
        old=self.wall;self.step(1000);self.fail(c,scope,403)
        self.step(1000)
        self.assertFalse(c.relay(dict(schemaVersion=1,scope=scope,sequence=3,outcome="online",
                                     requestWallMs=old,grant=self.grant(scope))))
        self.fail(c,scope,503,4);self.assertFalse(c.watch_offline())


if __name__=="__main__":unittest.main()

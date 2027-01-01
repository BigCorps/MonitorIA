"""Optional real V6 source / synthetic inotify + authenticated relay test."""
import hashlib
import json
import os
from pathlib import Path
import socket
import tempfile
import time
import types
import unittest
from geral_v6_adapter import GeralRuntime,render
from ordinary_relay import pinned_peer,process_stamp
from test_private_capture import SCOPE,MAX_MS

@unittest.skipUnless(os.environ.get("MONITORIA_TEST_GERAL_V6"),"needs reviewed GERAL V6 build")
class ActualGeralObserver(unittest.TestCase):
    def test_profile_expiry_quarantine_then_promotion(self):
        raw=Path(os.environ["MONITORIA_TEST_GERAL_V6"]).read_text()
        sha=os.environ["MONITORIA_TEST_GERAL_V6_SHA256"]
        self.assertEqual(hashlib.sha256(raw.encode()).hexdigest(),sha)
        m=types.ModuleType("geral_synthetic")
        exec(compile(render(raw,sha),"synthetic","exec"),m.__dict__)
        scope=dict(SCOPE,purpose="ordinary")
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=root/"clip-buffer"/scope["cameraId"];source.mkdir(parents=True,mode=0o700)
            archive=root/"archive";archive.mkdir(mode=0o700)
            relay_dir=root/"relay";relay_dir.mkdir(mode=0o750)
            state=root/"state";state.mkdir()
            m.GERAL_DIR=archive;m._GRESERVE=0 # synthetic sandbox only
            m._GORG=scope["organizationId"];m._GAGENT=scope["agentId"];m._GCAM=scope["cameraId"];m._GPROF=scope["bindingId"]
            m._gunpaused=lambda:None
            def pathdir(stack,path,*args):
                fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY);stack.callback(os.close,fd);return fd
            m._gpathdir=pathdir
            m._gphysical=lambda stack:("synthetic",pathdir(stack,state),pathdir(stack,source),os.getuid())
            expiry=[time.time()+60]
            def profile(*a,allow_expired=False,allow_missing=False):
                if not allow_expired and expiry[0]<=time.time():raise m._GStop("PERFIL_VENCIDO")
                return scope["revision"],expiry[0]
            m._gprofile=profile
            path=relay_dir/(scope["cameraId"]+".sock")
            peer=pinned_peer(os.getpid(),os.getuid(),os.getgid(),process_stamp(os.getpid()))
            try: probe=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
            except PermissionError as exc:
                if exc.errno==1:self.skipTest("AF_UNIX unavailable in execution sandbox")
                raise
            else:probe.close()
            runtime=GeralRuntime(scope,source,archive,path,peer,os.getgid(),owner=os.getuid())
            cap=runtime.observer(int(time.time())-1,m.__dict__)
            sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
            try:
                cap.attach()
                self.assertIsNotNone(runtime.bound)
                # Grant requested after receiver startup, then connect and send.
                time.sleep(.01)
                sock.connect(str(path))
                def send(seq,online):
                    now=time.time_ns()//1_000_000
                    frame=dict(schemaVersion=1,sequence=seq,scope=scope)
                    if online:frame.update(outcome="online",requestWallMs=now,
                        grant=dict(schemaVersion=1,capability="private_capture_only",scope=scope,
                        issuedAtMs=now,expiresAtMs=now+MAX_MS,captureFromMs=now-120000,captureUntilMs=now+MAX_MS))
                    else:frame.update(outcome="failure",status=503)
                    sock.sendall((json.dumps(frame)+"\n").encode())
                    runtime.poll()
                send(1,True);time.sleep(.02);send(2,False)
                expiry[0]=time.time()-1
                self.assertTrue(runtime.private());self.assertFalse(runtime.normal_allowed())
                cap.attach()
                name=f"{time.time_ns()//1_000_000:013d}-000001.ts"
                data=(b"G"+b"x"*187)*12
                with (source/name).open("wb") as writer:
                    stop=time.monotonic()+3
                    while name not in cap.pending and time.monotonic()<stop:cap.tick(.05)
                    self.assertIn(name,cap.pending)
                    time.sleep(.02);writer.write(data);writer.flush()
                    (source/name).unlink()
                stop=time.monotonic()+3
                while not cap.counters["private_preserved"] and time.monotonic()<stop:cap.tick(.05)
                self.assertEqual(cap.counters["private_preserved"],1,str(cap.counters))
                self.assertFalse((archive/name).exists())
                self.assertEqual(runtime.maintain(promote=True),(0,0))
                time.sleep(.02);expiry[0]=time.time()+60;send(3,True)
                self.assertEqual(runtime.maintain(promote=True),(1,len(data)))
                self.assertEqual((archive/name).read_bytes(),data)
                sock.close();runtime.poll();self.assertFalse(runtime.private())
            finally:
                sock.close();cap.reset();runtime.close()

    def test_real_renderer_guards_normal_scan(self):
        raw=Path(os.environ["MONITORIA_TEST_GERAL_V6"]).read_text()
        out=render(raw,os.environ["MONITORIA_TEST_GERAL_V6_SHA256"])
        self.assertIn("if continuity and (continuity.private() or not continuity.normal_allowed())",out)
        self.assertEqual(out.count("if continuity:authorize()"),1)
        self.assertIn("_gcycle(dest, since, resume, cap.pending, continuity)",out)

    def test_unverified_artifact_rejected(self):
        with self.assertRaises(ValueError):render("not a worker","0"*64)

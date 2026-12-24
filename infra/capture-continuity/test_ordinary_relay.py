import json
import os
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import Mock
from ordinary_relay import OrdinaryRelayServer,pinned_peer,process_stamp,MAX_SILENCE_S
from recorder_control import RecorderControl
from test_private_capture import SCOPE,NOW,MAX_MS

class TransportTest(unittest.TestCase):
    def setUp(self):
        self.scope=dict(SCOPE,purpose="ordinary")
        self.wall=NOW;self.mono=1000
        self.control=RecorderControl(self.scope,lambda:True,lambda:self.wall,lambda:self.mono)
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.root.chmod(0o750)
        self.path=self.root/(self.scope["cameraId"]+".sock")
        peer=pinned_peer(os.getpid(),os.getuid(),os.getgid(),process_stamp(os.getpid()))
        try:
            self.server=OrdinaryRelayServer(self.path,self.control,peer,os.getgid(),owner=os.getuid(),mono=lambda:self.mono/1000)
        except PermissionError as exc:
            # Distinguish explicitly unavailable AF_UNIX from other path failures.
            try: probe=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
            except PermissionError as e:
                if e.errno==1:self.skipTest("AF_UNIX unavailable in execution sandbox")
                raise
            else:probe.close();raise
        self.addCleanup(self.server.close)
        self.step(1000)
    def step(self,ms):self.wall+=ms;self.mono+=ms
    def connect(self):
        s=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);s.connect(str(self.path));self.addCleanup(s.close)
        return s
    def frame(self,seq=1,online=True):
        obj=dict(schemaVersion=1,sequence=seq,scope=self.scope)
        if online:
            obj.update(outcome="online",requestWallMs=self.wall,grant=dict(schemaVersion=1,capability="private_capture_only",
                scope=self.scope,issuedAtMs=self.wall,expiresAtMs=self.wall+MAX_MS,captureFromMs=NOW-1000,captureUntilMs=self.wall+MAX_MS))
        else:obj.update(outcome="failure",status=503)
        return (json.dumps(obj)+"\n").encode()
    def send(self,s,seq,online):
        s.sendall(self.frame(seq,online));self.server.poll()
    def test_peer_and_fd_disconnect_revoke(self):
        s=self.connect();self.send(s,1,True);self.step(1000);self.send(s,2,False)
        self.assertTrue(self.control.watch_offline())
        self.assertEqual(self.server.blocked_since_ms,self.wall)
        s.close();self.server.poll();self.assertFalse(self.control.watch_offline())
    def test_out_of_order_and_duplicate_json_fail_closed(self):
        s=self.connect();self.send(s,1,True);self.step(1000);self.send(s,3,False)
        self.assertIsNone(self.server.client);self.assertFalse(self.control.watch_offline())
        self.step(1000);s=self.connect()
        s.sendall(b'{"sequence":1,"sequence":1}\n');self.server.poll()
        self.assertIsNone(self.server.client)
    def test_fresh_reconnect_does_not_reuse_old_grant(self):
        s=self.connect();self.send(s,1,True);self.step(1000);self.send(s,2,False)
        s.close();self.server.poll()
        self.step(1000);s=self.connect();self.send(s,1,False)
        self.assertFalse(self.control.watch_offline())
        self.step(1000);self.send(s,2,True);self.step(1000);self.send(s,3,False)
        self.assertTrue(self.control.watch_offline())
    def test_silence_and_peer_identity(self):
        s=self.connect();self.send(s,1,True);self.step(1000);self.send(s,2,False)
        self.step((MAX_SILENCE_S+1)*1000);self.server.poll()
        self.assertFalse(self.control.watch_offline())
        self.server.verify_peer=lambda peer:False
        s=self.connect()
        self.send(s,1,True)
        self.assertIsNone(self.server.client)
    def test_fragmented_frame(self):
        s=self.connect();raw=self.frame()
        s.sendall(raw[:40]);self.server.poll();self.assertEqual(self.server.sequence,0)
        s.sendall(raw[40:]);self.server.poll();self.assertEqual(self.server.sequence,1)

class ProtocolUnitTest(unittest.TestCase):
    """Protocol logic with an in-memory peer; OS peer/path checks are a separate gate."""
    def setUp(self):
        self.scope=dict(SCOPE,purpose="ordinary")
        self.wall=NOW;self.mono=1000
        self.control=RecorderControl(self.scope,lambda:True,lambda:self.wall,lambda:self.mono)
        self.server=OrdinaryRelayServer.__new__(OrdinaryRelayServer)
        r=self.server
        r.control=self.control;r.listener=Mock();r.client=Mock();r.peer=(12,34,56)
        r.verify_peer=lambda peer:True;r.mono=lambda:self.mono/1000;r.last_at=r.mono()
        r._check_path=Mock();r._accept=Mock();r.buffer=b"";r.sequence=0;r.blocked_since_ms=0
        self.wall+=1000;self.mono+=1000
    def frame(self,seq,online):
        return TransportTest.frame(self,seq,online)
    def receive(self,raw):
        self.server.client.recv.return_value=raw
        self.server.poll()
    def test_fresh_grant_transient_eof(self):
        self.receive(self.frame(1,True));self.assertEqual(self.server.sequence,1)
        self.wall+=1000;self.mono+=1000
        self.receive(self.frame(2,False))
        self.assertTrue(self.control.watch_offline())
        self.receive(b"")
        self.assertFalse(self.control.watch_offline())
    def test_fragment_duplicate_sequence(self):
        raw=self.frame(1,True);self.receive(raw[:30]);self.assertEqual(self.server.sequence,0)
        self.receive(raw[30:]);self.assertEqual(self.server.sequence,1)
        self.receive(self.frame(1,False));self.assertIsNone(self.server.client)
        self.assertFalse(self.control.watch_offline())
    def test_explicit_denial_not_transient(self):
        self.receive(self.frame(1,True));self.wall+=1000;self.mono+=1000
        obj=json.loads(self.frame(2,False));obj["status"]=401
        self.receive(json.dumps(obj).encode()+b"\n")
        self.assertFalse(self.control.watch_offline())
        self.assertGreater(self.server.blocked_since_ms,0)
    def test_duplicate_key_and_silence(self):
        self.receive(b'{"sequence":1,"sequence":1}\n')
        self.assertIsNone(self.server.client)
    def test_silence(self):
        self.receive(self.frame(1,True))
        self.mono+=(MAX_SILENCE_S+1)*1000
        self.server.poll()
        self.assertIsNone(self.server.client)

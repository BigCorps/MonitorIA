import hashlib
import json
import base64
import os
from unittest.mock import patch
import io
import subprocess
import sys
import tempfile
import unittest
from email.message import Message
from pathlib import Path
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from video_audit_client import inventory, obtain, STORAGE, record_visual, unseal


class Response(io.BytesIO):
    status = 200
    headers = Message()
    headers["Content-Type"] = "video/mp4"


class ClientTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cam = {k: str(uuid4()) for k in ("organization_id", "site_id", "camera_id")}
        self.audit = str(uuid4())
        self.media = b"synthetic"
        self.history = []
        self.gets = []
        self.break_ack = False
        self.host = STORAGE
        self.broken = False
        self.item = dict(file_id=str(uuid4()), event_id=str(uuid4()))

    def rpc(self, tool, args):
        self.history.append((tool, args.copy()))
        if tool == "record_transfer":
            if self.break_ack:
                raise RuntimeError("pending")
            return {"accepted": True}
        if args["action"] == "reuse":
            return {"files": [dict(self.item, reused=True)]}
        path = "/".join((args["organization_id"], args["camera_id"], "2026/12/16",
                         self.item["event_id"], "clip.mp4"))
        url = "https://"+self.host+"/storage/v1/object/sign/event-clips/"+path+"?token=private"
        return {"files": [dict(self.item, audit_id=self.audit, url=url, transfer_id=str(uuid4()))]}

    def download(self, url):
        self.gets.append(url)
        return Response(b"bad" if self.broken else self.media)

    def access(self, agent="codex"):
        self.item.update(bytes=len(self.media), sha256=hashlib.sha256(self.media).hexdigest())
        with patch("video_audit_client.unseal", lambda signed,key: signed["url"]):
            return obtain(self.rpc, self.tmp.name, agent, self.audit, self.cam, "event", self.item, self.download)

    def test_mp4_original_and_agent_isolation(self):
        self.media = subprocess.check_output([
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=6:duration=2",
            "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1"])
        path, transferred = self.access()
        self.assertEqual(path.read_bytes(), self.media)
        self.assertEqual(transferred, len(self.media))
        self.item["file_id"] = str(uuid4())
        self.assertEqual(self.access(), (path, 0))
        self.assertEqual(len(self.gets), 1)
        other, n = self.access("claude")
        self.assertNotEqual(path, other)
        self.assertEqual(n, transferred)
        self.assertEqual(len(self.gets), 2)
        for p in (path, other):
            subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", str(p), "-f", "null", "-"], check=True)
        self.audit = str(uuid4())
        self.assertEqual(self.access()[1], transferred)
        print("MP4 sintético em bytes por transferência", transferred)

    def test_pending_ack_cache_and_corruption(self):
        self.break_ack = True
        with self.assertRaises(RuntimeError):
            self.access()
        pending = next(Path(self.tmp.name).rglob("*.receipt"))
        self.assertNotIn("token", pending.read_text())
        self.break_ack = False
        path, n = self.access()
        self.assertEqual(n, 0)
        self.assertEqual(len(self.gets), 1)
        path.write_bytes(b"truncated")
        self.assertEqual(self.access()[1], len(self.media))

    def test_forged_host_and_torn_download(self):
        self.host = "monitoria.cam"
        with self.assertRaises(RuntimeError):
            self.access()
        self.assertEqual(len(self.gets), 0)
        self.host = STORAGE
        self.broken = True
        with self.assertRaises(RuntimeError):
            self.access()
        self.assertEqual(self.history[-1][1]["outcome"], "failed")
        self.assertEqual(self.history[-1][1]["bytes"], 3)
        self.assertFalse(list(Path(self.tmp.name).rglob("*.mp4")))

    def test_node_to_private_worker_delivery(self):
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.rsa import generate_private_key
        key = generate_private_key(public_exponent=65537, key_size=3072)
        spki = key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        args = dict(transfer_id=str(uuid4()), audit_id=self.audit, file_id=self.item["file_id"])
        script = """
        const { seal } = require("./src/video-audit/delivery.ts");
        const [pub, payload] = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
        process.stdout.write(seal(pub, payload));
        """
        url = "https://synthetic.invalid/fixture?token=synthetic"
        delivery = subprocess.check_output(["node", "--import", "tsx", "-e", script],
                         cwd=Path(__file__).resolve().parents[1], text=True,
                         input=json.dumps([base64.b64encode(spki).decode(), dict(args,url=url)]))
        self.assertNotIn("token=",delivery)
        signed = dict(args, delivery=delivery)
        self.assertEqual(unseal(signed, key), url)
        other = generate_private_key(public_exponent=65537, key_size=3072)
        with self.assertRaises(PermissionError):
            unseal(signed, other)
        with self.assertRaises(PermissionError):
            unseal(dict(signed, file_id=str(uuid4())), key)

    def test_crash_on_both_sides_of_rename(self):
        original = os.replace
        for before in [True, False]:
            self.audit = str(uuid4())
            def crash(source, dest):
                if str(dest).endswith(".mp4"):
                    if not before:
                        original(source, dest)
                    raise KeyboardInterrupt()
                original(source, dest)
            n = len(self.gets)
            with patch("os.replace", crash), self.assertRaises(KeyboardInterrupt):
                self.access()
            path, count = self.access()
            self.assertEqual(count, 0)
            self.assertEqual(path.read_bytes(), self.media)
            self.assertEqual(len(self.gets), n+1)
            self.assertEqual(self.history[-2][1]["outcome"], "verified")
            self.assertEqual(self.history[-1][1]["action"], "reuse")

    def test_range_after_crash_and_rejected_full_body(self):
        class Torn(Response):
            def read(inner, n):
                if inner.tell():
                    raise KeyboardInterrupt()
                return inner.read1(3)
        self.download = lambda url: Torn(self.media)
        with self.assertRaises(KeyboardInterrupt):
            self.access()
        self.download = lambda url, offset: Response(self.media)
        with self.assertRaises(RuntimeError):
            self.access()
        self.assertEqual(next(Path(self.tmp.name).rglob("*.part")).read_bytes(), self.media[:3])
        def resume(url, offset):
            self.assertEqual(offset, 3)
            r = Response(self.media[offset:])
            r.status = 206
            r.headers = Message()
            r.headers["Content-Type"] = "video/mp4"
            r.headers["Content-Range"] = "bytes 3-8/9"
            return r
        self.download = resume
        path, n = self.access()
        self.assertEqual(path.read_bytes(), self.media)
        self.assertEqual(n, 6)
        self.assertEqual([a["bytes"] for t,a in self.history if t=="record_transfer"], [3, None, 6])
        self.assertEqual([a["resume_from"] for t,a in self.history if t=="get_evidence"], [0, 3, 3])

    def test_visual_must_be_explicit_and_immutable(self):
        path, _ = self.access()
        self.assertFalse(list(path.parent.glob("*.visual.json")))
        def commit(text, times):
            def confirm(tool, args):
                self.assertEqual(args["action"], "visual")
                return {"files": [dict(file_id=self.item["file_id"], visual_recorded=True)]}
            return record_visual(confirm, self.cam, "event", self.audit, self.item, path, text, times,root=self.tmp.name,agent="codex")
        observation = "Descrição de teste em vídeo sintético."
        for times in [[], [5, 3], [-1]]:
            with self.assertRaises(ValueError):
                commit(observation, times)
        note = commit(observation, [0, 10])
        self.assertEqual(note, commit(observation, [0, 10]))
        with self.assertRaises(ValueError):
            commit(observation+" alterada", [0, 10])

    def test_full_local_day_and_pagination(self):
        cursor = str(uuid4())
        def call(tool, args):
            self.assertEqual(args["from"], "2026-12-16T00:00:00-03:00")
            self.assertEqual(args["to"], "2026-12-17T00:00:00-03:00")
            return {"files": [1], "next_after": None if args.get("after") == cursor else cursor}
        self.assertEqual(list(inventory(call, self.cam, "event", "2026-12-16")), [1, 1])


if __name__ == "__main__":
    unittest.main()

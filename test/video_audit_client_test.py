import hashlib
import io
import subprocess
import sys
import tempfile
import unittest
from email.message import Message
from pathlib import Path
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from video_audit_client import inventory, obtain, STORAGE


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

    def test_full_local_day_and_pagination(self):
        cursor = str(uuid4())
        def call(tool, args):
            self.assertEqual(args["from"], "2026-12-16T00:00:00-03:00")
            self.assertEqual(args["to"], "2026-12-17T00:00:00-03:00")
            return {"files": [1], "next_after": None if args.get("after") == cursor else cursor}
        self.assertEqual(list(inventory(call, self.cam, "event", "2026-12-16")), [1, 1])


if __name__ == "__main__":
    unittest.main()

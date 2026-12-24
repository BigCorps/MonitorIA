"""Isolated private reader checks. The fixture contains synthetic colors only."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import types
import unittest
from unittest.mock import patch

here = Path(__file__).resolve().parent
api = types.ModuleType("assembled")
for file in (here / "segments.py", here / "pairgrab.py"):
    exec(compile(file.read_bytes(), str(file), "exec"), api.__dict__)


def synthetic(size):
    return subprocess.check_output(
        ["/usr/bin/ffmpeg", "-v", "error", "-f", "lavfi", "-i",
         "color=c=blue:s="+size+":r=10:d=3", "-an", "-c:v", "mpeg2video", "-threads", "1",
         "-f", "mpegts", "pipe:1"], timeout=8)


def dimensions(image):
    v = subprocess.check_output(["/usr/bin/ffprobe", "-v", "error", "-f", "mjpeg",
                                 "-show_entries", "stream=width,height", "-of", "json", "pipe:0"],
                                input=image, timeout=5)
    stream, = json.loads(v)["streams"]
    return stream["width"], stream["height"]


class TestPairGrab(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = synthetic("704x480")

    def setUp(self):
        self.t = tempfile.TemporaryDirectory()
        self.addCleanup(self.t.cleanup)
        self.path = Path(self.t.name)
        self.fd = os.open(self.path, os.O_DIRECTORY | os.O_RDONLY)
        self.addCleanup(os.close, self.fd)
        self.now = int(time.time())
        self.start = self.now - 7200
        self.since = self.start - 10
        self.cache = {}
        self.seed()

    def put(self, i, *, mask="06d", data=None, start=None):
        start = self.start if start is None else start
        f = self.path / (str(start*1000) + "-" + format(i, mask) + ".ts")
        f.write_bytes(self.data if data is None else data)
        f.chmod(0o600)
        os.utime(f, times=(start + i*3,)*2)
        return f

    def seed(self, data=None):
        self.files = [self.put(i, data=data) for i in range(11)]

    def index(self, start=3, end=5):
        return api.pair_index(self.fd, self.since, self.now, self.start+start, self.start+end)

    def grab(self, rows, offset=4):
        return api.pair_jpeg(self.fd, rows, self.start + offset, self.since, self.cache)

    def test_private_older_than_tail(self):
        self.assertEqual(api.recent_segments(self.fd, self.since, self.now), [])
        with patch.object(api._segos, "open", side_effect=AssertionError()):
            rows = self.index()
        self.assertEqual(rows, [r for r in api.recent_segments(self.fd, self.since,
                               self.start+40) if r[0] < self.start+17])
        self.assertEqual(api.check_span(self.fd, rows, self.since, self.start+4,
                                       self.start+5, self.cache), "duration_ok")
        with patch.object(api, "_segprobe", side_effect=AssertionError()):
            self.assertEqual(dimensions(self.grab(rows)), (704,480))
        self.assertEqual(len(self.cache), 1)
        self.assertTrue(all(isinstance(x, float) for x in self.cache.values()))
        self.assertEqual(set(self.path.iterdir()), set(self.files))

    def test_wide_and_tall_preserve_proportions(self):
        for size in ("1536x1048", "1600x900", "540x960"):
            self.seed(data=synthetic(size))
            w, h = dimensions(self.grab(self.index()))
            a,b = map(int, size.split("x"))
            self.assertLessEqual(w, min(1280,a))
            self.assertLessEqual(h, min(872,b))
            self.assertAlmostEqual(w/h, a/b, delta=.006)

    def test_reject_expired_pre_activation_and_too_recent(self):
        rows = self.index()
        with patch.object(api, "_segprobe", side_effect=AssertionError()):
            self.since = self.start+4
            self.assertIsNone(self.grab(rows))
            self.assertNotIn(rows[1], self.index())
            self.since = self.start-10
            self.now = self.start + 30*3600 + 100
            self.assertFalse(self.index())
            with patch.object(api._pairtime,"time",return_value=self.now):
                self.assertIsNone(self.grab(rows))
            self.now = self.start+8
            self.assertFalse(self.index(4,5))
            with patch.object(api._pairtime,"time",return_value=self.now):
                self.assertIsNone(self.grab(rows))

    def test_wrong_target_replacement_or_ambiguous_row(self):
        rows = self.index()
        with patch.object(api, "_segprobe", side_effect=AssertionError()):
            self.assertIsNone(self.grab(rows+rows))
            self.assertIsNone(self.grab([(*rows[1][:2], "../a.ts", *rows[1][3:])]))
            self.assertIsNone(self.grab([(*rows[1][:2], "/root/a.ts", *rows[1][3:])]))
            self.assertIsNone(self.grab([(self.start+2, *rows[1][1:])]))
            self.assertIsNone(self.grab([("bad",)]))
            self.assertIsNone(self.grab(rows, float("nan")))
            self.assertFalse(self.index(2,float("inf")))
            self.assertFalse(self.index(7,3))
            self.files[2].rename(self.path/"original")
            self.put(2)
            self.assertIsNone(self.grab(rows))

    def test_disallow_unsafe_ancestor_alias_and_links(self):
        rows = self.index()
        with patch.object(api, "_segprobe", side_effect=AssertionError()):
            self.path.chmod(0o755)
            self.assertFalse(self.index())
            self.assertIsNone(self.grab(rows))
            self.path.chmod(0o700)
            alias = self.put(2, mask="d")
            self.assertIsNone(self.grab(rows))
            self.assertNotIn(rows[1],self.index())
            alias.unlink()
            os.link(self.files[2], alias)
            self.assertIsNone(self.grab(rows))
            alias.unlink()
            self.files[1].unlink()
            self.files[1].symlink_to(self.files[2])
            self.assertIsNone(self.grab(rows))
            self.assertNotIn(rows[1],self.index())

    def test_discard_after_replacement_during_decode(self):
        def swap(*args):
            self.files[2].rename(self.path/"renamed")
            self.put(2)
            return b'invalid'
        with patch.object(api, "_pair_decode", side_effect=swap) as decode:
            self.assertIsNone(self.grab(self.index()))
            decode.assert_called_once()

    def test_bad_duration_bad_packet_timeout(self):
        with patch.object(api, "_pair_decode", side_effect=AssertionError()):
            with patch.object(api, "_segduration",return_value=1.2):
                self.assertIsNone(self.grab(self.index()))
            self.put(2, data=b"x"*752)
            with patch.object(api, "_segduration",return_value=3):
                self.assertIsNone(self.grab(self.index()))
        self.put(2)
        with patch.object(api,"_pair_decode",side_effect=subprocess.TimeoutExpired("ffmpeg",5)):
            self.assertIsNone(self.grab(self.index()))

    def test_drop_privileges_and_disable_network_protocols(self):
        with patch.object(api._segos,"geteuid",return_value=0), patch.object(api._segproc,"run") as call:
            call.return_value.stdout = b""
            self.assertIsNone(api._pair_decode(self.data,1))
            argv, = call.call_args.args
            kw = call.call_args.kwargs
            self.assertEqual(argv[argv.index("-protocol_whitelist")+1],"pipe")
            self.assertEqual(argv[argv.index("-frames:v")+1],"1")
            self.assertEqual(kw["user"],65534)
            self.assertEqual(kw["group"],65534)
            self.assertEqual(kw["extra_groups"],[])
            self.assertTrue(kw["close_fds"])
            self.assertNotIn("pass_fds",kw)
            self.assertEqual(kw["input"],self.data)

    def test_mask_removes_surrounding_pixels_and_rejects_bad_geometry(self):
        area=[dict(x=x,y=y) for x,y in ((.2,.2),(.7,.2),(.7,.6),(.2,.6))]
        img=api._pair_decode(synthetic('320x240'),.3,area)
        result=subprocess.check_output(['/usr/bin/ffmpeg','-v','error','-i','pipe:0','-pix_fmt','rgb24',
                                       '-f','rawvideo','pipe:1'],input=img,timeout=5)
        self.assertLess(max(result[:3]),10)
        self.assertGreater(result[3*(320*94+135)+2],200)
        for bad in (area[::-1], [], [*area[:3],dict(x=2,y=.4)], [area[0]]*4):
            with self.assertRaises(ValueError):
                api._opaque_exterior(bad)

    def test_one_frame_before_resizing_and_masking(self):
        mask = [dict(x=x, y=y) for x,y in ((.1,.1),(.9,.1),(.9,.9),(.1,.9))]
        with patch.object(api._segproc, "run") as call:
            call.return_value.stdout = b""
            api._pair_decode(self.data, 2.618, mask)
            args, = call.call_args.args
            self.assertNotIn("-ss", args)
            filters = args[args.index("-vf") + 1]
            self.assertTrue(filters.startswith(
                "trim=start=2.618000,trim=end_frame=1,setpts=PTS-STARTPTS,scale="))
            self.assertIn(",format=yuv420p,geq=", filters)
            self.assertEqual(call.call_args.kwargs["timeout"], 5)
            self.assertEqual(args[args.index("-frames:v") + 1], "1")

    def test_masked_moving_video_selects_next_frame_and_never_replays_last(self):
        # A still-color source would hide an incorrect seek or a repeated frame.
        clip = subprocess.check_output(
            ["/usr/bin/ffmpeg", "-v", "error", "-f", "lavfi", "-i",
             "testsrc2=s=320x240:r=10:d=3", "-c:v", "mpeg2video", "-threads", "1",
             "-f", "mpegts", "pipe:1"], timeout=8)
        mask = [dict(x=x, y=y) for x,y in ((.1,.1),(.9,.1),(.9,.9),(.1,.9))]
        frames = [api._pair_decode(clip, t, mask) for t in (0, 2.5, 2.56, 2.6, 2.9, 2.99)]
        self.assertTrue(all(frames[:5]))
        self.assertEqual(frames[2], frames[3])
        self.assertEqual(len(set(frames[:5])), 4)
        self.assertIsNone(frames[5])

    def test_invalid_offset_rejected_before_decode(self):
        with patch.object(api._segproc, "run", side_effect=AssertionError()):
            for t in (-.01, float("nan"), float("inf"), True, "0", 10):
                self.assertIsNone(api._pair_decode(self.data, t))


if __name__ == "__main__":
    unittest.main()

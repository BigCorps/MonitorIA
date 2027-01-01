"""Linux, no root or network. Run python3 -IB .../test_early_capture.py."""
import os
from pathlib import Path
import runpy
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
V4 = HERE.parents[1] / 'public/downloads/monitoria-onii-daily-v4.py'
PATCH = runpy.run_path(str(HERE / 'patch.py'))['patch_v4']
CODE = (HERE / 'early_capture.py').read_text()
BASE = V4.read_text()
PROGRAM = PATCH(BASE, CODE)
WIRE = (b'\x47' + bytes(187)) * 10


def wait(ok):
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        if ok():
            return
        time.sleep(.01)
    raise AssertionError('timeout')


@unittest.skipUnless(sys.platform.startswith('linux'), "Linux inotify")
class Capture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.src = root / 'src'
        self.dst = root / 'dst'
        self.src.mkdir()
        self.dst.mkdir(mode=0o700)
        self.name = '1700000000000-000007.ts'
        self.source = self.src / self.name
        self.dest = self.dst / self.name
        self.m = {'__name__': 'private_early'}
        exec(compile(PROGRAM, 'v4', 'exec'), self.m)
        self.assertEqual(self.m["RETENTION"], 30*3600)
        self.assertEqual(self.m["MAX_BYTES"], 24*1024**3)
        self.assertEqual(self.m["MIN_FREE"], 20*1024**3)
        self.m['MIN_FREE'] = 0
        self.state = self.m['State']()
        self.window = (time.time()-3600, time.time()+3600)
        self.state.set(self.window, [])

    def start(self):
        self.c = self.m['start_early_capture'](self.src, self.dst, self.state)
        self.addCleanup(self.c.stop)
        self.assertTrue(self.c.ready.wait(2))

    def write_open(self):
        f = self.source.open('wb')
        self.addCleanup(f.close)
        f.write(WIRE)
        f.flush()
        wait(lambda: self.c.snapshot()['held'] == 1)
        return f

    def test_unlink_before_close_and_final_bytes(self):
        self.start()
        f = self.write_open()
        self.source.unlink()
        f.write(WIRE)
        f.flush()
        ts = os.fstat(f.fileno()).st_mtime_ns
        self.assertFalse(self.dest.exists())
        f.close()
        wait(lambda: self.c.snapshot().get('rescued') == 1)
        self.assertEqual(self.dest.read_bytes(), WIRE*2)
        self.assertEqual(self.dest.stat().st_mtime_ns, ts)
        self.assertEqual(self.dest.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.c.total, 2*len(WIRE))
        self.assertFalse(self.source.exists())

    def test_regular_close_does_not_change_source_or_count_twice(self):
        self.start()
        f = self.write_open()
        f.close()
        wait(lambda: self.c.snapshot().get("copied") == 1)
        self.assertEqual(self.source.read_bytes(), self.dest.read_bytes())
        self.assertNotEqual(self.source.stat().st_ino, self.dest.stat().st_ino)
        self.assertEqual(self.c.count, 1)
        self.assertEqual(self.m['preserve'](self.src, self.dst, self.window, self.c.total, time.time()+7), (0,0,False))

    def test_authorization_expires_and_recovery_regrants(self):
        self.start()
        f = self.write_open()
        with self.state.lock:
            self.state.deadline = time.monotonic()-1
        self.state.set(self.window, [])
        f.close()
        wait(lambda: not self.c.snapshot()['held'])
        self.assertFalse(self.dest.exists())

    def test_revoked_during_commit(self):
        self.start()
        f = self.write_open()
        original = os.fsync
        def revoke(fd):
            original(fd)
            self.state.set(None, [])
        with patch.object(os, 'fsync', side_effect=revoke):
            f.close()
            wait(lambda: self.c.snapshot().get('revoked') == 1)
        self.assertEqual(list(self.dst.iterdir()), [])

    def test_no_lease(self):
        self.state.set(None, [])
        self.start()
        self.source.write_bytes(WIRE)
        time.sleep(.25)
        self.assertFalse(self.dest.exists())
        self.assertEqual(self.c.snapshot()['held'], 0)

    def test_existing_target_and_startup_count(self):
        self.dest.write_bytes(b'original')
        self.start()
        self.write_open().close()
        wait(lambda: self.c.snapshot().get("existing") == 1)
        self.assertEqual(self.dest.read_bytes(), b'original')
        self.assertEqual((self.c.total,self.c.count),(8,1))

    def test_quota_contended_with_main_scan(self):
        self.start()
        self.c.max_bytes = len(WIRE)
        with self.c.guard:
            f = self.write_open()
            f.close()
            other = self.dst / '1700000000000-000004.ts'
            other.write_bytes(WIRE)
            self.c.total,self.c.count = self.m['inventory'](self.dst, time.time())
        wait(lambda: self.c.snapshot().get("limited") == 1)
        self.assertEqual((self.c.total,self.c.count),(len(WIRE),1))
        self.assertEqual(list(self.dst.iterdir()),[other])

    def test_held_does_not_block_recovery_or_allow_scanner_to_grab_open_file(self):
        self.start()
        with self.state.archive_lock:
            f = self.write_open()
            with self.c.guard:
                self.assertEqual(self.m['preserve'](self.src,self.dst,self.window,self.c.total,time.time()+8,self.c.pending), (0,0,False))
                f.close()
            wait(self.dest.exists)
        self.assertEqual(self.dest.read_bytes(), WIRE)

    def test_reject_short_and_invalid_transport(self):
        self.start()
        self.source.write_bytes(b'x'*188)
        wait(lambda: self.c.snapshot().get('invalid') == 1)
        (self.src/'1700000000000-000008.ts').write_bytes(bytes(len(WIRE)))
        wait(lambda: self.c.snapshot().get('invalid') == 2)
        self.assertFalse(list(self.dst.iterdir()))

    def test_fail_closed_on_io_error(self):
        self.start()
        f = self.write_open()
        with patch.object(os, 'fsync', side_effect=OSError('disk')):
            f.close()
            wait(lambda: self.c.snapshot().get('io_error') == 1)
        self.assertEqual(list(self.dst.iterdir()), [])
        self.assertEqual(self.c.total,0)
        self.assertEqual(self.source.read_bytes(),WIRE)

    def test_no_symlink_or_fifo(self):
        self.start()
        other = self.src / 'unrelated'
        other.write_bytes(WIRE)
        self.source.symlink_to(other)
        os.mkfifo(self.src / '1700000000000-000008.ts')
        time.sleep(.25)
        self.assertTrue(self.c.online)
        self.assertFalse(list(self.dst.iterdir()))

    def test_expired_segment_and_free_space(self):
        self.start()
        f = self.write_open()
        os.utime(f.fileno(), (time.time()-31*3600,)*2)
        f.close()
        wait(lambda: self.c.snapshot().get('invalid') == 1)
        self.c.min_free = 2**62
        (self.src / '1700000000000-000009.ts').write_bytes(WIRE)
        wait(lambda: self.c.snapshot().get('limited') == 1)
        self.assertFalse(list(self.dst.iterdir()))

    def test_multiple_unlinked_segments_reordered(self):
        self.start()
        with self.c.guard:
            files = []
            for index in range(3):
                path = self.src / f'1700000000000-{index:06d}.ts'
                stream = path.open('wb')
                self.addCleanup(stream.close)
                files.append((path, stream))
                stream.write(WIRE * (index+1))
            wait(lambda: self.c.snapshot()['held'] == 3)
            for path, stream in reversed(files):
                path.unlink()
                stream.close()
        wait(lambda: self.c.snapshot().get('rescued') == 3)
        for idx, (path, _) in enumerate(files):
            self.assertEqual((self.dst/path.name).read_bytes(), WIRE*(idx+1))
        self.assertEqual(self.c.total, len(WIRE)*6)
        self.assertEqual(self.c.count,3)

    def test_patch_requires_reviewed_v4(self):
        with self.assertRaises(ValueError):
            PATCH(BASE+'# unknown', CODE)
        with self.assertRaises(ValueError):
            PATCH(PROGRAM, CODE)
        with self.assertRaises(ValueError):
            PATCH(BASE.replace('RETENTION=72*3600','RETENTION=30*3600'),CODE)
        self.assertIn('"DESDE_UTC",1700000000,', PATCH(BASE,CODE,1700000000))

    def test_fallback_requires_successor_and_ts_sync(self):
        self.c = self.m['_EarlyCapture'](self.src,self.dst,self.state)
        self.source.write_bytes(WIRE)
        now=time.time()
        os.utime(self.source,(now-17,now-17))
        fn=lambda: self.m['preserve'](self.src,self.dst,self.window,0,now,(),self.c)
        self.assertEqual(fn()[1],0)
        (self.src/'1700000000000-000008.ts').write_bytes(WIRE)
        self.source.write_bytes(bytes(len(WIRE)))
        os.utime(self.source,(now-17,now-17))
        self.assertEqual(fn()[1],0)
        self.source.write_bytes(WIRE)
        os.utime(self.source,(now-17,now-17))
        self.assertEqual(fn()[1],1)
        self.assertEqual(self.dest.read_bytes(), WIRE)

    def test_revoked_scan_cannot_publish(self):
        self.start()
        old=self.c._authorization()
        self.state.set(None, [])
        self.state.set(self.window, [])
        tmp=self.dst/'.copy-test'
        tmp.write_bytes(WIRE)
        self.assertFalse(self.c.publish(tmp,self.dest,old,time.time()-10))
        self.assertFalse(self.dest.exists())
        self.assertTrue(self.c.publish(tmp,self.dest,self.c._authorization(),time.time()-10))


if __name__ == '__main__':
    unittest.main(verbosity=2)

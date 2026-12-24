import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

if __package__:
    from . import segments as s
else:
    import segments as s


class TestSegments(unittest.TestCase):
    epoch = 1798000000

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.fd = os.open(temp.name, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.fd)
        self.since = self.epoch + 1
        self.cache = {}

    def write(self, index, end, data=b'0'*752, run=0, fmt='06d'):
        p = self.base / (str((self.epoch + run)*1000)+'-'+format(index, fmt)+'.ts')
        p.write_bytes(data)
        p.chmod(0o600)
        ns = int(1e9*(self.epoch+end))
        os.utime(p, ns=(ns, ns))
        return p

    def read(self, time=25):
        return s.recent_segments(self.fd, self.since, self.epoch+time)

    def check(self, rows, a=4, b=8):
        return s.check_span(self.fd, rows, self.since, self.epoch+a, self.epoch+b, self.cache)

    def seed(self, count=4, data=b'0'*752):
        for index in range(count):
            self.write(index,(index+1)*3,data)

    def test_metadata_only(self):
        self.seed()
        self.write(4, 15)
        self.write(5, 18)
        self.write(6, 21)
        self.write(7, 22)
        with patch.object(s._segos,'open',side_effect=AssertionError()):
            rows = self.read()
            self.assertEqual(len(rows),6)
            self.assertEqual(rows,self.read())
            self.assertEqual(rows[0][:2],(self.epoch+3,self.epoch+6))
            self.assertEqual(rows[-1][1],self.epoch+21)

    def test_only_consecutive_same_run(self):
        self.write(0,3)
        self.write(1,6)
        self.write(3,9)
        self.write(4,12)
        self.write(0,13,run=12)
        self.write(1,16,run=12)
        rows=self.read()
        self.assertEqual(len(rows),3)
        with patch.object(s,'_segprobe',side_effect=AssertionError()):
            self.assertEqual(self.check(rows,4,11),'gap')
            self.assertEqual(self.check(rows,10,15),'gap')
            self.assertEqual(self.check(rows,4,27),'unverified')
            self.assertEqual(self.check(rows,0,5),'gap')

    def test_old_files_and_unsafe_objects(self):
        self.seed()
        self.since=self.epoch+4
        rows=self.read()
        self.assertEqual(len(rows),2)
        self.assertEqual(rows[0][0],self.epoch+6)
        with patch.object(s,'_segprobe',side_effect=AssertionError()):
            self.assertEqual(self.check(rows,5,7),'gap')
        os.link(self.base/rows[0][2],self.base/'aux')
        self.assertEqual(self.read(),[])
        self.assertEqual(self.check(rows,6,9),'unverified')

    def test_symlink_swap_and_alias(self):
        self.seed()
        rows=self.read()
        target=self.base/rows[0][2]
        target.unlink()
        target.symlink_to(self.base/rows[1][2])
        with patch.object(s,'_segprobe',side_effect=AssertionError()):
            self.assertEqual(self.check(rows),'unverified')
            self.assertEqual(len(self.read()),1)
            self.write(2,9,fmt='d')
            self.assertEqual(self.read(),[])

    def test_boundaries_drift_cache_and_replacement(self):
        self.seed()
        rows=self.read()
        with patch.object(s,'_segprobe',return_value=3) as probe:
            self.assertEqual(self.check(rows,3,6),'duration_ok')
            self.assertEqual(probe.call_count,1)
            self.assertEqual(self.check(rows),'duration_ok')
            self.assertEqual(self.check(rows),'duration_ok')
            self.assertEqual(probe.call_count,2)
            (self.base/rows[0][2]).unlink()
            self.write(1,6,data=b'X'*940)
            self.assertEqual(self.check(rows),'unverified')
        self.cache.clear()
        rows=self.read()
        with patch.object(s,'_segprobe',return_value=1.6):
            self.assertEqual(self.check(rows,5,12),'clock')

    def test_tail_is_bounded(self):
        for i in range(400):
            self.write(i,i+2)
        rows=self.read(407)
        self.assertEqual(len(rows),300)
        self.assertEqual(rows[-1][1],self.epoch+401)
        self.assertEqual(len(self.read(1071)),50)

    def test_malformed_bytes(self):
        self.seed()
        self.assertEqual(self.check(self.read()),'unverified')
        self.assertFalse(self.cache)

    @unittest.skipUnless(Path('/usr/bin/ffmpeg').exists(),'ffmpeg needed')
    def test_real_synthetic_mpegts(self):
        data=subprocess.check_output(['/usr/bin/ffmpeg','-v','error','-f','lavfi','-i',
          'color=c=blue:s=160x120:r=10:d=3','-an','-c:v','mpeg2video','-threads','1',
          '-f','mpegts','pipe:1'],timeout=10)
        self.seed(data=data)
        rows=self.read()
        self.assertEqual(self.check(rows),'duration_ok')
        self.assertEqual(len(self.cache),2)
        self.assertEqual(self.check(rows,3,6),'duration_ok')


if __name__=='__main__':
    unittest.main()

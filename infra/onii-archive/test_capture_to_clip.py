"""Full private archive -> unchanged fiscal validator with synthetic media only."""
import datetime
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

HERE = Path(__file__).resolve().parent


def wait_for(condition):
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(.01)
    raise AssertionError('inotify timeout')


@unittest.skipUnless(sys.platform.startswith("linux") and shutil.which("ffmpeg")
                     and shutil.which("ffprobe"), "Linux + FFmpeg")
class EndToEnd(unittest.TestCase):
    def test_full_window_after_agent_eviction(self):
        program = runpy.run_path(str(HERE/'patch.py'))['render']()
        v = {'__name__': 'test_capture'}
        exec(compile(program, 'test_capture', 'exec'), v)
        v['MIN_FREE'] = 0
        h = v['load_helper'](HERE.parents[1]/'public/downloads/monitoria-onii-archive-recovery-v3.py')
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            src, dst = root/'cam', root/'archive'
            src.mkdir()
            dst.mkdir(mode=0o700)
            subprocess.run(['ffmpeg','-v','error','-nostdin','-f','lavfi','-i',
                            'testsrc2=size=128x96:rate=10:duration=155','-c:v','libx264',
                            '-threads','1','-g','50','-keyint_min','50','-sc_threshold','0',
                            '-bf','0','-f','segment','-segment_time','5','-reset_timestamps','1',
                            str(root/'%06d.ts')], check=True, timeout=60)
            origin = int(time.time()) - 190
            state = v['State']()
            state.set((origin-50,origin+500),[])
            capture = v['start_early_capture'](src,dst,state)
            try:
                self.assertTrue(capture.ready.wait(3))
                for i, ts in enumerate(sorted(root.glob('*.ts'))):
                    path = src / (str(origin*1000)+'-'+ts.name)
                    data = ts.read_bytes()
                    with path.open('wb') as file:
                        file.write(data[:188])
                        file.flush()
                        wait_for(lambda: path.name in capture.pending)
                        if i in (5,6,12):
                            path.unlink()
                        file.write(data[188:])
                        file.flush()
                        stop = origin + 5*(i+1)
                        os.utime(file.fileno(), (stop,stop))
                    wait_for(lambda: (dst/path.name).is_file())
                    self.assertEqual((dst/path.name).read_bytes(), data)
                self.assertEqual(capture.snapshot()['rescued'],3)
                rows = h.inventory(dst)
                self.assertEqual(len(rows),31)
                def stamp(sec):
                    return datetime.datetime.fromtimestamp(origin+sec,datetime.timezone.utc).isoformat()
                job = dict(start=stamp(6),end=stamp(146))
                out, duration = h.build(rows,[x[0] for x in rows],job,root)
                self.assertAlmostEqual(duration,140,delta=3)
                self.assertTrue(out.is_file())
                # A truly missing segment must still block the fiscal clip.
                missing = rows[:7] + rows[8:]
                with self.assertRaisesRegex(ValueError,'archive_discontinuity'):
                    h.build(missing,[x[0] for x in missing],job,root)
            finally:
                capture.stop()


if __name__ == '__main__':
    unittest.main()

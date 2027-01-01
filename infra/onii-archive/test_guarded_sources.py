from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import patch
import json
import os
import types


ROOT = Path(__file__).resolve().parent
FILES = ROOT.parents[1]
UNIT = (ROOT/'guarded_sources.py').read_text()


def load(base):
    if base.name == 'modified':
        import runpy
        code=runpy.run_path(str(ROOT/'patch.py'))['render']()
        mod=types.ModuleType('onii_guard_test')
        exec(compile(code,'early','exec'),mod.__dict__)
        return mod
    path = base/'public/downloads/monitoria-onii-daily-v4.py'
    code = path.read_text()
    mark = 'def originals('
    assert code.count(mark) == 1
    mod = types.ModuleType('onii_guard_test')
    exec(compile(code.replace(mark, UNIT+'\n'+mark), str(path), 'exec'), mod.__dict__)
    return mod


class Guard(TestCase):
    def setUp(self):
        self.d = load(FILES/'modified')
        td = TemporaryDirectory(dir=ROOT)
        self.addCleanup(td.cleanup)
        base = Path(td.name)
        self.source = base/'state/clip-buffer/cam'
        self.box = base/'state/event-video-evidence/cam/ev-1.sources'
        self.archive = base/'archive'
        for p in [self.source, self.box, self.archive]:
            p.mkdir(parents=True, mode=0o700)
        self.now = 1800000000
        self.window = (self.now-240000, self.now+1800)
        self.prefix = '1799800000000-'
        self.t = self.now-37.123
        self.ts = (bytes([0x47])+bytes(187))*4
        self.setup_sources()
        self.free = SimpleNamespace(free=40*1024**3)
        self.usage = patch.object(self.d.shutil, 'disk_usage', return_value=self.free)
        self.usage.start()
        self.addCleanup(self.usage.stop)

    def setup_sources(self):
        self.left = self.archive/(self.prefix+'000011.ts')
        self.right = self.archive/(self.prefix+'000013.ts')
        self.name = self.prefix+'000012.ts'
        self.target = self.archive/self.name
        self.copy = self.box/('0000-'+self.name)
        self.job = self.box/'job.json'
        for p, tm in [(self.left,self.t-3),(self.right,self.t+3)]:
            p.write_bytes(self.ts)
            os.utime(p,(tm,tm))
        self.copy.write_bytes(self.ts)
        self.row = dict(file=self.copy.name, name=self.name, bytes=len(self.ts),
            modifiedAt=self.t*1000, startedAt=self.t*1000-3000,
            sourcePath='/in-container/state/clip-buffer/cam/'+self.name)
        self.manifest = dict(eventId='ev-1', request=dict(requestId='local-ev-1',eventId='ev-1'),
            segments=[self.row])
        self.save()

    def save(self):
        self.job.write_text(json.dumps(self.manifest))

    def run_cycle(self,total=0):
        return self.d.repair_sources(self.source,self.archive,self.window,total,self.now)

    def deny(self):
        self.assertEqual(self.run_cycle(),(0,0,False))
        self.assertFalse(self.target.exists())

    def test_repair_and_replay(self):
        original = self.job.read_bytes()
        self.assertEqual(self.run_cycle(),(len(self.ts),1,False))
        self.assertEqual(self.target.read_bytes(),self.ts)
        self.assertAlmostEqual(self.target.stat().st_mtime,self.t,places=5)
        self.assertEqual(self.target.stat().st_mode & 0o777,0o600)
        self.assertEqual(self.target.stat().st_nlink,1)
        self.assertEqual(self.job.read_bytes(),original)
        self.assertNotEqual(self.copy.stat().st_ino,self.target.stat().st_ino)
        self.assertEqual(self.run_cycle(),(0,0,False))
        self.assertEqual(len(list(self.archive.iterdir())),3)

    def test_regular_unmodified_v4(self):
        self.d = load(FILES)
        self.assertEqual(self.run_cycle(),(len(self.ts),1,False))

    def test_window_and_expiry(self):
        win = self.window
        for self.window in [None, (self.now-2,self.now+10), (self.now-80,self.now-1)]:
            self.deny()
        self.window = win
        self.t = self.now-30*3600-1
        self.setup_sources()
        self.deny()

    def test_fake_entry_or_wrong_event(self):
        checks = [(self.row,'sourcePath','/etc/passwd'),(self.row,'modifiedAt',float('nan')),
                   (self.row,'sourcePath','/../../clip-buffer/cam/'+self.name),
                   (self.row,'sourcePath','/state/clip-buffer/other/'+self.name),
                   (self.row,'modifiedAt',self.t*1000+6000),(self.row,'bytes',False),
                   (self.row,'file','../'+self.name),(self.row,'name','../'+self.name),
                   (self.manifest,'eventId','ev-2'), (self.manifest,'request',{}),
                   (self.manifest,'segments',[self.row,self.row]), (self.manifest,'segments',[False])]
        for obj,k,bad in checks:
            old = obj[k]
            obj[k] = bad
            self.save()
            self.deny()
            obj[k] = old

    def test_file_change_invalid_ts(self):
        for b in [self.ts[:-1],bytes(len(self.ts)),self.ts+bytes(188)]:
            self.copy.write_bytes(b)
            self.deny()

    def test_link_source_destination_and_manifest(self):
        self.copy.unlink()
        self.copy.symlink_to(self.left)
        self.deny()
        self.copy.unlink()
        os.link(self.left,self.copy)
        self.deny()
        self.copy.unlink()
        self.copy.write_bytes(self.ts)
        self.target.symlink_to(self.box/'missing')
        self.deny()
        self.assertTrue(self.target.is_symlink())
        self.target.unlink()
        renamed = self.job.rename(self.box/'other')
        self.job.symlink_to(renamed)
        self.deny()

    def test_cross_session(self):
        self.right.rename(self.archive/'1799800000123-000013.ts')
        self.deny()

    def test_wrong_camera_and_linked_folder(self):
        other = self.source.parent/'other'
        other.mkdir()
        (other.parent.parent/'event-video-evidence'/'other').symlink_to(self.box.parent)
        self.source = other
        self.deny()

    def test_disk_hold(self):
        self.assertEqual(self.run_cycle(self.d.MAX_BYTES-1),(0,0,True))
        self.free.free = self.d.MIN_FREE
        self.assertEqual(self.run_cycle(), (0,0,True))
        self.assertFalse(self.target.exists())

    def test_concurrent_reader_no_replace(self):
        real = self.d.read_local
        def race(*args):
            data = real(*args)
            if args[1].endswith('.ts'):
                self.target.write_bytes(b'keep')
            return data
        with patch.object(self.d,'read_local',side_effect=race):
            self.assertEqual(self.run_cycle(),(0,0,False))
        self.assertEqual(self.target.read_bytes(),b'keep')
        self.assertFalse(list(self.archive.glob('.copy-*')))


if __name__ == '__main__':
    main()

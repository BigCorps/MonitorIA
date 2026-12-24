import json
import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
import importlib.util

spec = importlib.util.spec_from_file_location('partial_media', Path(__file__).with_name('partial_media.py'))
pm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pm)


def fixture(size, with_sound=False):
    argv=['/usr/bin/ffmpeg','-v','error','-f','lavfi','-i','testsrc2=size='+size+':rate=10:duration=2']
    if with_sound:
        argv+=['-f','lavfi','-i','anullsrc=r=16000:cl=mono:d=2','-c:a','aac']
    return subprocess.check_output(argv+['-c:v','libx264','-threads','1','-g','10',
                                        '-f','mpegts','pipe:1'],timeout=10)


class Media(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.raw=fixture('160x96')
        cls.other=fixture('240x160')
        cls.audio=fixture('160x96',True)

    def setUp(self):
        t=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent)
        self.addCleanup(t.cleanup)
        self.home=Path(t.name)
        self.start=int(time.time()-500)*1000
        self.runid=self.start-5000

    def row(self, index, offset, *, run=None, data=None, folder=None):
        start=self.runid if run is None else run
        path=(folder or self.home)/f'{start}-{index:06d}.ts'
        path.write_bytes(self.raw if data is None else data)
        path.chmod(0o600)
        ns=(self.start+offset)*1000000
        os.utime(path,ns=(ns,ns))
        return (path.stat().st_mtime,start,index,path)

    def collect(self,rows,authorize=lambda:None):
        return list(pm.parts(rows,self.start,self.start+140000,authorize))

    def bounds(self,rows):
        return [(a-self.start,b-self.start) for a,b,_ in self.collect(rows)]

    def test_real_remux_no_sound_no_original_changes(self):
        rows=[self.row(i,i*2000-1000) for i in range(1,4)]
        before=[(x[3].stat().st_mtime_ns,x[3].read_bytes()) for x in rows]
        pieces=self.collect(rows)
        self.assertEqual(len(pieces),1)
        a,b,clip=pieces[0]
        self.assertEqual((a-self.start,b-self.start),(-1000,5000))
        with pm._sealed(clip) as fd:
            obj=json.loads(subprocess.check_output(['/usr/bin/ffprobe','-v','error','-of','json',
                '-show_entries','stream=codec_type,codec_name,width,height,duration','-i',pm._fdpath(fd)],
                pass_fds=(fd,),timeout=10))
        st,=obj['streams']
        self.assertEqual((st['codec_type'],st['codec_name'],st['width'],st['height']),('video','h264',160,96))
        self.assertAlmostEqual(float(st['duration']),6,delta=0.2)
        self.assertEqual(before,[(x[3].stat().st_mtime_ns,x[3].read_bytes()) for x in rows])
        self.assertEqual(len(list(self.home.iterdir())),3)

    def test_strip_audio(self):
        clip=self.collect([self.row(1,2000,data=self.audio)])[0][2]
        with pm._sealed(clip) as fd:
            shape,ms,n=pm._inspect(fd,'mov')
        self.assertEqual(shape,('h264',160,96))
        self.assertEqual(n,20)

    def test_split_missing_index_session_clock_resolution(self):
        rows=[self.row(1,2000),self.row(3,4000),self.row(4,6000,run=self.runid+1),
              self.row(5,9000,run=self.runid+1),self.row(6,11000,run=self.runid+1,data=self.other)]
        self.assertEqual(self.bounds(rows),[(0,2000),(2000,4000),(4000,6000),(7000,9000),(9000,11000)])

    def test_bad_media_between_good_segments(self):
        rows=[self.row(1,2000),self.row(2,4000,data=b'G'+self.raw[1:177]),self.row(3,6000)]
        self.assertEqual(self.bounds(rows),[(0,2000),(4000,6000)])

    def test_window_end_is_exclusive(self):
        rows=[self.row(0,0),self.row(1,140000),self.row(2,142000),self.row(3,152000)]
        self.assertEqual(self.bounds(rows),[(138000,140000)])
        self.assertEqual(self.bounds([self.row(4,141000)]),[(139000,141000)])
        with self.assertRaises(ValueError):
            list(pm.parts(rows,self.start,self.start+141000,lambda:None))

    def test_no_ambiguous_or_mixed_inventory(self):
        row=self.row(1,2000)
        self.assertRaises(ValueError,self.collect,[row,row])
        directory=self.home/'other'
        directory.mkdir()
        other=self.row(2,4000,folder=directory)
        self.assertRaises(ValueError,self.collect,[row,other])
        self.assertRaises(ValueError,self.collect,[other,row])

    def test_links_age_mode_mtime_size(self):
        r=self.row(1,2000)
        path=r[3]
        with patch.object(pm.time,'time',return_value=r[0]+108000):
            self.assertEqual(self.collect([r]),[])
        with patch.object(pm.time,'time',return_value=r[0]+1):
            self.assertEqual(self.collect([r]),[])
        path.chmod(0o644)
        self.assertEqual(self.collect([r]),[])
        path.chmod(0o600)
        self.assertEqual(self.collect([(r[0]+1,*r[1:])]),[])
        hard=self.home/'copy'
        os.link(path,hard)
        self.assertEqual(self.collect([r]),[])
        path.unlink()
        path.symlink_to(hard)
        self.assertEqual(self.collect([r]),[])
        linked=self.home/'linked'
        linked.symlink_to(self.home)
        self.assertEqual(self.collect([(*r[:3],linked/path.name)]),[])
        self.assertEqual(self.collect([self.row(2,4000,data=bytes(4*1024**2+1))]),[])

    def test_propagate_revocation_before_read_and_before_yield(self):
        row=self.row(1,2000)
        for stop in [1,2,4]:
            called=0
            def auth():
                nonlocal called
                called+=1
                if called>=stop:raise PermissionError('denied')
            with self.assertRaises(PermissionError):
                self.collect([row],auth)

    def test_split_when_memory_ceiling_would_be_exceeded(self):
        rows=[self.row(1,2000),self.row(2,4000)]
        with patch.object(pm,'_MAX_INPUT',len(self.raw)+10):
            self.assertEqual(self.bounds(rows),[(0,2000),(2000,4000)])

    def test_low_output_cap_cannot_publish_truncated_file(self):
        row=self.row(1,2000)
        with patch.object(pm,'_MAX_OUTPUT',100):
            self.assertEqual(self.collect([row]),[])

    def test_reverify_after_remux(self):
        row=self.row(1,2000)
        remux=pm._remux
        def changed(group):
            data=remux(group)
            row[3].unlink()
            return data
        with patch.object(pm,'_remux',side_effect=changed):
            self.assertEqual(self.collect([row]),[])


if __name__=='__main__':
    unittest.main()

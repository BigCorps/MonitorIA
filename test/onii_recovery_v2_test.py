"""Offline regression: no credentials, camera images, API calls or uploads."""
import datetime, hashlib, importlib.util, os, pathlib, subprocess, tempfile, unittest
from unittest import mock

ROOT=pathlib.Path(__file__).resolve().parents[1]
DOWNLOADS=ROOT/'public'/'downloads'
HELPER=DOWNLOADS/'monitoria-onii-archive-recovery-v2.py'
DAILY=DOWNLOADS/'monitoria-onii-daily-v2.py'

def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

h=load('onii_v2',HELPER)
daily=load('onii_daily_v2',DAILY)

def stamp(t):
    return datetime.datetime.fromtimestamp(t,datetime.timezone.utc).isoformat()

class RecoveryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory()
        cls.root=pathlib.Path(cls.tmp.name)
        cls.origin=1700000000.0
        # Five-second GOPs reproduce the actual short stream-copy issue with
        # a request starting one second after a keyframe. No real footage.
        subprocess.run(['ffmpeg','-v','error','-nostdin','-f','lavfi','-i',
            'testsrc2=size=128x96:rate=10:duration=155','-c:v','libx264','-threads','1',
            '-g','50','-keyint_min','50','-sc_threshold','0','-bf','0','-f','segment',
            '-segment_time','5','-reset_timestamps','1',str(cls.root/'1700000000000-%06d.ts')],
            check=True,timeout=60,capture_output=True)
        t=cls.origin
        for p in sorted(cls.root.glob('*.ts')):
            t+=h.duration(str(p)); os.utime(p,(t,t))
        cls.rows=h.inventory(cls.root)
        cls.ends=[r[0] for r in cls.rows]
    @classmethod
    def tearDownClass(cls): cls.tmp.cleanup()
    def job(self,offset):
        return {'start':stamp(self.origin+offset),'end':stamp(self.origin+offset+140)}
    def test_version_pair_and_v1_immutable(self):
        self.assertEqual(daily.HELPER_SHA,hashlib.sha256(HELPER.read_bytes()).hexdigest())
        self.assertEqual(hashlib.sha256((DOWNLOADS/'monitoria-onii-archive-recovery-v1.py').read_bytes()).hexdigest(),
                         'afb79beeb21c0738cf2e9c1847198a59cde5c5ea2e6b089cd74ad206417deaff')
        self.assertEqual(hashlib.sha256((DOWNLOADS/'monitoria-onii-daily-v1.py').read_bytes()).hexdigest(),
                         'eb7051544a1762ed3b398f43566b29215ccf87fb267f0caedaf9a471ddd29a23')
    def test_clean_copy_fast_path(self):
        with tempfile.TemporaryDirectory() as td:
            d={}; out,seconds=h.build(self.rows,self.ends,self.job(5),pathlib.Path(td),d)
            self.assertEqual(d,{'method':'copy'}); self.assertAlmostEqual(seconds,140,delta=3)
            self.assertEqual(out.name,'clip.mp4')
    def test_short_keyframe_copy_recovers_with_vfr(self):
        with tempfile.TemporaryDirectory() as td:
            d={}; out,seconds=h.build(self.rows,self.ends,self.job(6),pathlib.Path(td),d)
            self.assertEqual(d,{'copy_failure':'incomplete_video','method':'reencode_vfr'})
            self.assertAlmostEqual(seconds,140,delta=3)
            self.assertEqual(h.probe_video(out)[1],(128,96))
    def test_gap_refused_before_any_assembly(self):
        rows=self.rows[:9]+self.rows[10:]
        with tempfile.TemporaryDirectory() as td:
            with mock.patch.object(h,'duration',side_effect=lambda _:5),mock.patch.object(h.subprocess,'run') as runner:
                with self.assertRaisesRegex(ValueError,'archive_discontinuity'):
                    h.build(rows,[r[0] for r in rows],self.job(6),pathlib.Path(td),{})
                runner.assert_not_called()
    def test_missing_end_refused(self):
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaisesRegex(ValueError,'missing_end'):
                h.build(self.rows,self.ends,self.job(40),pathlib.Path(td),{})
    def test_fallback_rejects_invalid_duration_and_does_not_decode(self):
        with tempfile.TemporaryDirectory() as td:
            # Simulate both assembly attempts finishing but still missing
            # the required coverage; neither attempt can be uploaded.
            with mock.patch.object(h,'duration',side_effect=lambda _:5),mock.patch.object(h,'probe_video',return_value=(5,(128,96))),mock.patch.object(h,'validate_output',side_effect=[ValueError('incomplete_video'),ValueError('incomplete_video')]),mock.patch.object(h.subprocess,'run') as runner:
                with self.assertRaisesRegex(ValueError,'incomplete_video'):
                    h.build(self.rows,self.ends,self.job(6),pathlib.Path(td),{})
                self.assertEqual(runner.call_count,2)
                fallback=runner.call_args_list[1].args[0]
                self.assertIn('vfr',fallback);self.assertIn('1:90000',fallback)
    def test_sanitized_logs(self):
        self.assertEqual(h.failure_reason(ValueError('secret URL')), 'unexpected_media_error')
        self.assertEqual(h.failure_reason(ValueError('archive_discontinuity')), 'archive_discontinuity')
        self.assertEqual(h.failure_reason(subprocess.CalledProcessError(1,['secret'])), 'media_command_failed')

if __name__=='__main__': unittest.main(verbosity=2)

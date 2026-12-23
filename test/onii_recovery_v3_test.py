"""Run the complete v2 regression corpus against the new pair as well."""
import pathlib, tempfile, unittest
import onii_recovery_v2_test as suite

suite.HELPER=suite.DOWNLOADS/'monitoria-onii-archive-recovery-v3.py'
suite.DAILY=suite.DOWNLOADS/'monitoria-onii-daily-v3.py'
suite.daily=suite.load('daily_v3',suite.DAILY)
h=suite.h=suite.daily.load_helper(suite.HELPER)

class Continuity(suite.RecoveryTest):
    def test_irrelevant_predecessor(self):
        rows=list(self.rows)
        t,run,num,path=rows[0]
        rows[0]=(t-3,run-1,num,path)
        with tempfile.TemporaryDirectory() as td:
            details={}
            out,secs=h.build(rows,[r[0] for r in rows],self.job(6),pathlib.Path(td),details)
            self.assertTrue(details['preroll_removed'])
            self.assertAlmostEqual(secs,140,delta=3)
            self.assertTrue(out.exists())

    def test_missing_start(self):
        with self.assertRaisesRegex(ValueError,'archive_discontinuity'):
            h.continuity([(1,1,0),(10,2,1)],[5,5],4,9,{})

    def test_refuse_session_and_sequence_changes(self):
        for run,index,kind in [(2,2,'session'),(1,3,'sequence')]:
            d={}
            with self.assertRaisesRegex(ValueError,'archive_discontinuity'):
                h.continuity([(5,1,0),(10,1,1),(15,run,index)],[5]*3,4,14,d)
            self.assertEqual(d['boundary'],kind)

    def test_uncompensated_delay(self):
        d={}
        with self.assertRaisesRegex(ValueError,'archive_discontinuity'):
            h.continuity([(5,1,0),(12,1,1),(17,1,2)],[5]*3,4,16,d)
        self.assertEqual(d,{'boundary':'clock','delta_ms':2000})

    def test_recover_only_exact_originals(self):
        import json,shutil
        daily=suite.daily
        with tempfile.TemporaryDirectory() as temp:
            base=pathlib.Path(temp)
            source=base/'clip-buffer'/'cam'
            source.mkdir(parents=True)
            folder=base/'event-video-evidence'/'cam'/'event.sources'
            folder.mkdir(parents=True)
            parts=self.rows[:8]+self.rows[12:]
            items=[]
            for n,(t,_,_,p) in enumerate(self.rows[8:12]):
                name=f'{n:04d}-{p.name}'
                shutil.copyfile(p,folder/name)
                items.append(dict(name=p.name,file=name,modifiedAt=t*1000,bytes=p.stat().st_size))
            manifest=folder/'job.json'
            manifest.write_text(json.dumps(dict(eventId='event',segments=items)))
            window=(self.origin-100,self.origin+400)
            now=self.origin+200
            with unittest.mock.patch.object(daily.time,'time',return_value=now), unittest.mock.patch.object(
                    daily.shutil,'disk_usage',return_value=unittest.mock.Mock(free=30*daily.GIB)):
                def attempt(case,src=source,grant=window):
                    td=base/case
                    td.mkdir()
                    details={}
                    out,sec=daily.build_daily(h,src,parts,[r[0] for r in parts],self.job(5),td,details,grant)
                    self.assertEqual(details['originals'],4)
                    self.assertAlmostEqual(sec,140,delta=3)
                    self.assertTrue(out.is_file())
                attempt('good')
                with self.assertRaisesRegex(ValueError,'archive_discontinuity'): attempt('foreign',source.parent/'other')
                with self.assertRaisesRegex(ValueError,'archive_discontinuity'): attempt('expired',grant=(self.origin-10,self.origin+30))
                last=folder/items[-1]['file']
                last.unlink()
                with self.assertRaisesRegex(ValueError,'archive_discontinuity'): attempt('missing')
                last.symlink_to(self.rows[11][3])
                with self.assertRaisesRegex(ValueError,'archive_discontinuity'): attempt('link')
                last.unlink()
                last.write_bytes(b'bad')
                with self.assertRaisesRegex(ValueError,'archive_discontinuity'): attempt('size')

if __name__=='__main__': unittest.main(verbosity=2)

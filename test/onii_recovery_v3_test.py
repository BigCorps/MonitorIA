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

    def test_dense_pair_with_a_late_close(self):
        rows=list(self.rows)
        rows[9]=(rows[9][0]+2,*rows[9][1:])
        with tempfile.TemporaryDirectory() as td:
            details={}
            out,seconds=h.build(rows,[r[0] for r in rows],self.job(5),pathlib.Path(td),details)
            self.assertTrue(details['paired_close'])
            self.assertAlmostEqual(seconds,140,delta=3)
            self.assertTrue(out.exists())

    def test_compensation_cannot_hide_a_hole(self):
        for run,index,dense in [(2,2,True),(1,3,True),(1,2,False)]:
            rows=[(5,1,0,'a'),(12,1,1,'b'),(15,run,index,'c'),(20,run,index+1,'d')]
            with unittest.mock.patch.object(h,'dense_video',return_value=dense):
                with self.assertRaisesRegex(ValueError,'archive_discontinuity'):
                    h.continuity(rows,[5]*4,4,19,{})

    def test_interior_pts_gap(self):
        with unittest.mock.patch.object(h.subprocess,'run',return_value=unittest.mock.Mock(
                stderr=b'',stdout=b'{"packets":[{"pts_time":0},{"pts_time":0.1},{"pts_time":3}]}')):
            self.assertFalse(h.dense_video('a',3))
if __name__=="__main__": unittest.main(verbosity=2)

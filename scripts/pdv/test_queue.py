import importlib.util
import json
import multiprocessing
import tempfile
import time
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('queue_pdv',Path(__file__).with_name('pilot_queue.py'))
queue=importlib.util.module_from_spec(spec); spec.loader.exec_module(queue)
ORG='11111111-1111-4111-8111-111111111111'
SESSION='22222222-2222-4222-8222-222222222222'

def manifest(org=ORG):
    from datetime import datetime, timezone
    start='2026-10-27T12:00:00Z';end='2026-10-27T12:00:01Z'
    return json.dumps({'version':1,'organizationId':org,'sessionId':SESSION,'cameraId':SESSION,'zoneId':SESSION,
      'branchId':'37766','terminalId':'A','authorizationReference':'SYNTHETIC_ONLY','startedAt':start,'endedAt':end,
      'deadline':datetime.fromtimestamp(time.time()+3600,timezone.utc).isoformat(),'clockOffsetSeconds':0,
      'clockUncertaintyMs':0,'unitsComparable':False,'sessionWindowComplete':False,
      'sessions':[{'id':SESSION,'startedAt':start,'endedAt':end}],
      'zone':[{'x':0,'y':0},{'x':1,'y':0},{'x':1,'y':1}],'direction':'left-to-right',
      'clips':[{'assetId':SESSION,'filePath':'/synthetic.mp4','clipStartedAt':start,'sha256':'0'*64}],'sales':[]})

def compete(path, output):
    output.put(queue.claim(queue.connect(path)))

class QueueTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.path=str(Path(self.temp.name)/'queue.db');self.db=queue.connect(self.path)
    def tearDown(self):
        self.db.close();self.temp.cleanup()
    def test_idempotency_and_changed_payload(self):
        raw=manifest();first=queue.enqueue(self.db,'job',raw)
        self.assertEqual(first,queue.enqueue(self.db,'job',raw))
        changed=json.loads(raw);changed['unitsComparable']=True
        with self.assertRaisesRegex(ValueError,'idempotency_conflict'):queue.enqueue(self.db,'job',json.dumps(changed))
        changed['rtsp']='private-secret'
        with self.assertRaisesRegex(ValueError,'manifest_invalid'):queue.enqueue(self.db,'secret',json.dumps(changed))
        self.assertEqual(self.db.execute("SELECT count(*) FROM jobs WHERE manifest LIKE '%private-secret%'").fetchone()[0],0)
    def test_process_concurrency(self):
        queue.enqueue(self.db,'job',manifest())
        output=multiprocessing.Queue();workers=[multiprocessing.Process(target=compete,args=(self.path,output)) for _ in range(4)]
        for w in workers:w.start()
        results=[output.get(timeout=10) for _ in workers]
        for w in workers:w.join(10);self.assertEqual(w.exitcode,0)
        self.assertEqual(sum(r is not None for r in results),1)
    def test_restart_fencing_and_budget(self):
        queue.enqueue(self.db,'job',manifest());now=time.time();old=queue.claim(self.db,now)
        self.db.close();self.db=queue.connect(self.path)
        new=queue.claim(self.db,now+151)
        self.assertNotEqual(old['fence'],new['fence'])
        self.assertFalse(queue.finish(self.db,old,{'status':'inconclusive'},100,now=now+152))
        self.assertTrue(queue.finish(self.db,new,{'status':'inconclusive'},100,failed=True,now=now+152))
        last=queue.claim(self.db,now+160);self.assertEqual(last['attempts'],3)
        queue.finish(self.db,last,{'status':'inconclusive'},100,failed=True,now=now+161)
        queue.enqueue(self.db,'new-revision',manifest())
        self.assertIsNone(queue.claim(self.db,now+170))
        self.assertEqual(self.db.execute("SELECT state FROM jobs WHERE job='new-revision'").fetchone()[0],'inconclusive')
    def test_deadline_and_cross_tenant(self):
        queue.enqueue(self.db,'same',manifest());other='33333333-3333-4333-8333-333333333333'
        queue.enqueue(self.db,'same',manifest(other))
        now=time.time();row=queue.claim(self.db,now)
        self.assertFalse(queue.finish(self.db,row,{'status':'inconclusive'},1,now=now+3601))
        queue.claim(self.db,now+3601)
        self.assertEqual(self.db.execute("SELECT count(*) FROM jobs WHERE state='inconclusive'").fetchone()[0],2)
    def test_malformed_manifest_cannot_block_deadline_sweep(self):
        raw=json.loads(manifest());raw['clips']=[None]
        with self.assertRaisesRegex(ValueError,'manifest_invalid'):queue.enqueue(self.db,'bad',json.dumps(raw))
        queue.enqueue(self.db,'legacy-bad',manifest())
        self.db.execute("UPDATE jobs SET manifest=?,deadline=? WHERE job='legacy-bad'",(json.dumps(raw),time.time()-1))
        queue.enqueue(self.db,'good',manifest())
        self.assertEqual(queue.claim(self.db)['job'],'good')
        self.assertEqual(self.db.execute("SELECT state FROM jobs WHERE job='legacy-bad'").fetchone()[0],'inconclusive')
    def test_timeout_kills_process_group_and_records_retry(self):
        import os, sys
        from unittest.mock import patch
        queue.enqueue(self.db,'slow',manifest())
        real_popen=queue.subprocess.Popen
        marker=Path(self.temp.name)/'pid'
        code="import os,time,pathlib; pathlib.Path("+repr(str(marker))+").write_text(str(os.getpid())); time.sleep(10)"
        def slow(args,**kwargs):
            return real_popen(args[:2]+['0.3s',sys.executable,'-c',code],**kwargs)
        with patch.object(queue,'RUN_SECONDS',.3),patch.object(queue.subprocess,'Popen',side_effect=slow):
            self.assertTrue(queue.work_once(self.db,'unused'))
        pid=int(marker.read_text())
        try:
            os.kill(pid,0)
            # A terminated orphan may remain a zombie until PID 1 reaps it; it consumes no CPU.
            self.assertEqual(Path('/proc/'+str(pid)+'/stat').read_text().split()[2],'Z')
        except ProcessLookupError:
            pass
        row=self.db.execute('SELECT state,attempts,result FROM jobs').fetchone()
        self.assertEqual(row['state'],'queued');self.assertEqual(row['attempts'],1)
        self.assertEqual(json.loads(row['result'])['reason'],'processing_failed')
    def test_reject_conclusive_result(self):
        queue.enqueue(self.db,'job',manifest());row=queue.claim(self.db)
        queue.finish(self.db,row,{'status':'matched'},0)
        result=json.loads(self.db.execute('SELECT result FROM jobs').fetchone()[0])
        self.assertEqual(result['status'],'inconclusive');self.assertEqual(result['reason'],'invalid_result')

if __name__=='__main__':unittest.main()

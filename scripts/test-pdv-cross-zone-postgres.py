#!/usr/bin/env python3
"""Local PG17.6, network=none, synthetic compatible schema; NOT production clone."""
import concurrent.futures, hashlib, json, pathlib, subprocess, time, unittest, uuid
ROOT=pathlib.Path(__file__).resolve().parents[1]
IMAGE='postgres@sha256:ef257d85f76e48da1c64832459b59fcaba1a4dac97bf5d7450c77753542eee94'
MIGRATION='20261031015437_pdv_cross_zone_atomic_context_off.sql'
DOCKER=['docker','--host=unix:///var/run/docker.sock']
def uid(n):return f'00000000-0000-4000-8000-{n:012}'
def lit(x):return "'"+str(x).replace("'","''")+"'"
def js(x):return lit(json.dumps(x,separators=(',',':')))+'::jsonb'
class NativeCrossZone(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.name='pdv-cross-zone-'+uuid.uuid4().hex[:12]
  subprocess.run(DOCKER+['run','-d','--rm','--network=none','--name',cls.name,'-e','POSTGRES_HOST_AUTH_METHOD=trust',IMAGE],check=True,capture_output=True)
  try:
   for _ in range(100):
    if subprocess.run(DOCKER+['exec',cls.name,'pg_isready','-h','127.0.0.1','-U','postgres'],capture_output=True).returncode==0:break
    time.sleep(.1)
   cls.sql('''create role anon;create role authenticated;create role service_role bypassrls;create schema storage;create schema private;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(bucket_id text);alter table storage.objects enable row level security;
create table organizations(id uuid primary key);create table cameras(id uuid primary key,organization_id uuid references organizations);
create table camera_profiles(id uuid primary key,organization_id uuid references organizations,camera_id uuid references cameras,is_active boolean);
create table camera_zones(id uuid primary key,organization_id uuid references organizations,camera_profile_id uuid references camera_profiles,polygon jsonb,zone_type text);
create table pdv_legal_camera_bindings(id uuid primary key default gen_random_uuid(),organization_id uuid references organizations,camera_id uuid references cameras,zone_id uuid references camera_zones,branch_code text,terminal_id text,status text);
create table operational_sessions(id uuid primary key,organization_id uuid references organizations,camera_id uuid references cameras,ended_at timestamptz);create table storage_assets(id uuid primary key,organization_id uuid,camera_id uuid,kind text,status text,deleted_at timestamptz,expires_at timestamptz,content_sha256 text);''')
   for name in ['20261016020000_pdv_legal_minimal_storage_off.sql','20261027190220_pdv_visual_queue_off.sql','20261027194524_pdv_visual_retry_off.sql','20261028010751_pdv_visual_storage_off.sql','20261028013121_pdv_visual_calibration_off.sql','20261028134816_pdv_temporal_sessions_off.sql','20261028190243_pdv_temporal_reconciliation_off.sql',MIGRATION]:cls.sql((ROOT/'supabase/migrations'/name).read_text())
   cls.sql(f"insert into organizations values('{uid(1)}'),('{uid(99)}');insert into cameras values('{uid(2)}','{uid(1)}');insert into pdv_temporal_gates values('{uid(1)}',true);grant all on all tables in schema public to service_role;")
  except BaseException:
   subprocess.run(DOCKER+['rm','-f',cls.name],capture_output=True);raise
 @classmethod
 def tearDownClass(cls):subprocess.run(DOCKER+['rm','-f',cls.name],check=True,capture_output=True)
 @classmethod
 def sql(cls,text,fail=False):
  p=subprocess.run(DOCKER+['exec','-i',cls.name,'psql','-h','127.0.0.1','-U','postgres','-XqAt','-v','ON_ERROR_STOP=1'],input=text,text=True,capture_output=True)
  if not fail and p.returncode:raise AssertionError(p.stderr)
  return p if fail else p.stdout.strip()
 def setUp(self):
  self.sql('truncate pdv_legal_sale_records,pdv_temporal_sessions,camera_profiles,camera_zones,pdv_legal_camera_bindings cascade;')
  poly='[{"x":0,"y":0},{"x":0.45,"y":0},{"x":0.45,"y":1},{"x":0,"y":1}]'
  self.sql(f"insert into camera_profiles values('{uid(4)}','{uid(1)}','{uid(2)}',true);insert into camera_zones values('{uid(5)}','{uid(1)}','{uid(4)}','{poly}','service'),('{uid(6)}','{uid(1)}','{uid(4)}','{poly}','service');"+self.binding())
  self.sequence={'version':1,'organizationId':uid(1),'cameraId':uid(2),'sessionId':uid(3),'zoneId':uid(5),'branchId':'37766','terminalId':'8CFE728B0857','startedAt':'2026-10-28T12:00:00Z','endedAt':'2026-10-28T12:00:01Z','clock':{'status':'unverified','offsetSeconds':0,'uncertaintyMs':None},'coverage':{'sessionComplete':False,'maximumGapMs':1000},'frames':[{'evidenceId':uid(10),'sequence':0,'offsetMs':0},{'evidenceId':uid(11),'sequence':1,'offsetMs':1000}]}
  self.digest=hashlib.sha256(json.dumps(self.sequence,separators=(',',':')).encode()).hexdigest()
  self.frames=[{'evidenceId':uid(10),'sha256':'a'*64},{'evidenceId':uid(11),'sha256':'a'*64}]
  self.result={'version':1,'sessionId':uid(3),'visualDigest':self.digest,'status':'inconclusive','reason':'ambiguous','candidateSaleKey':None,'registeredUnits':None,'observedUnits':None,'difference':None,'checkedAt':'2026-10-28T12:00:10Z','partialTrackCount':0,'citedMovementCount':0}
  self.sql(self.session())
 def binding(self,n=7,zone=5,terminal='8CFE728B0857'):
  return f"insert into pdv_legal_camera_bindings values('{uid(n)}','{uid(1)}','{uid(2)}','{uid(zone)}','37766','{terminal}','draft');"
 def session(self,n=3,zone=5,terminal='8CFE728B0857'):
  seq={**self.sequence,'sessionId':uid(n),'zoneId':uid(zone),'terminalId':terminal};digest=hashlib.sha256(json.dumps(seq,separators=(',',':')).encode()).hexdigest();visual={'version':1,'digest':digest,'sequence':seq,'analysis':{}}
  return f"insert into pdv_temporal_sessions(organization_id,session_id,camera_id,digest,sequence,frames,state,visual) values('{uid(1)}','{uid(n)}','{uid(2)}','{digest}',{js(seq)},{js(self.frames)},'done',{js(visual)});"
 def load(self):return json.loads(self.sql(f"select pdv_temporal_load_reconciliation_v2('{uid(1)}','{uid(3)}');"))
 def commit(self,fingerprint=None,result=None):return f"select pdv_temporal_commit_reconciliation_v2('{uid(1)}','{uid(3)}','{fingerprint or self.load()['fingerprint']}',{js(self.result if result is None else result)});"
 def sale(self,n='synthetic-sale',terminal='8CFE728B0857'):
  return f"insert into pdv_legal_sale_records(organization_id,branch_code,terminal_id,sale_id,opened_at,received_at,registered_units,cancelled_units) values('{uid(1)}','37766','{terminal}','{n}','2026-10-28T12:00:00Z','2026-10-28T12:00:01Z',1,0);"
 def enable_timing(self):
  poly=json.loads(self.sql(f"select polygon from camera_zones where id='{uid(5)}';"));zone={'version':1,'profileId':uid(4),'zoneId':uid(5),'polygonHash':hashlib.sha256(json.dumps(poly,separators=(',',':')).encode()).hexdigest()}
  times=[{**f,'capturedAt':f'2026-10-28T12:00:0{i}Z'} for i,f in enumerate(self.frames)]
  self.sql(f"insert into pdv_visual_calibrations(id,organization_id,camera_id,zone_id,profile_id,zone_polygon,branch_code,terminal_id,measured_at,clock_offset_seconds,uncertainty_ms,direction,approved,approval_reference) values('{uid(80)}','{uid(1)}','{uid(2)}','{uid(5)}','{uid(4)}',{js(poly)},'37766','8CFE728B0857','2026-10-28T11:59:00Z',0,50,'left-to-right',true,'synthetic-only');insert into pdv_temporal_timing_proofs(id,organization_id,session_id,digest,calibration_id,zone_context,first_frame_at,frame_timings,uncertainty_ms,approved,approval_reference) values('{uid(81)}','{uid(1)}','{uid(3)}','{self.digest}','{uid(80)}',{js(zone)},'2026-10-28T12:00:00Z',{js(times)},50,true,'synthetic-only');")
 def test_fiscal_insert_update_delete_invalidates_projection_preserves_audit(self):
  self.enable_timing()
  for statement in [self.sale(),f"update pdv_legal_sale_records set has_item_cancellation=true,cancelled_units=1 where sale_id='synthetic-sale';",f"insert into pdv_legal_sale_items(organization_id,branch_code,terminal_id,sale_id,line_position,quantity) values('{uid(1)}','37766','8CFE728B0857','synthetic-sale',1,1);", "update pdv_legal_sale_items set is_cancelled=true;", "delete from pdv_legal_sale_items;", "delete from pdv_legal_sale_records;"]:
   self.assertEqual(self.sql(self.commit()),'t');history=self.sql('select count(*) from pdv_temporal_reconciliations;')
   self.sql('set role service_role;'+statement)
   self.assertEqual(self.sql("select reconciliation is null and reconciliation_digest is null and reconciliation_after='-infinity'::timestamptz from pdv_temporal_sessions;"),'t');self.assertEqual(self.sql('select count(*) from pdv_temporal_reconciliations;'),history)
  self.assertEqual(self.sql("select count(*) from pg_trigger where tgname like '%temporal_v2' and (tgtype::int&1)=0;"),'6')
 def test_sale_committed_before_cas_changes_fingerprint_and_rollback_is_atomic(self):
  self.enable_timing();old=self.load()['fingerprint'];self.sql(self.sale());self.assertEqual(self.sql(self.commit(old)),'f');self.assertEqual(self.sql(self.commit()),'t')
  before=self.sql('select reconciliation_digest from pdv_temporal_sessions;');self.sql("begin;update pdv_legal_sale_records set cancelled_units=1;rollback;");self.assertEqual(self.sql('select reconciliation_digest from pdv_temporal_sessions;'),before);self.assertEqual(self.sql('select cancelled_units from pdv_legal_sale_records;'),'0.000')
 def test_fiscal_writer_after_cas_waits_then_invalidates_before_its_commit(self):
  self.enable_timing();self.sql(self.sale());command=self.commit()
  holder=subprocess.Popen(DOCKER+['exec','-i',self.name,'psql','-h','127.0.0.1','-U','postgres','-XqAt','-v','ON_ERROR_STOP=1'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
  holder.stdin.write("set application_name='pdv-cas-holder';begin;"+command+'select pg_sleep(1);commit;');holder.stdin.close()
  try:
   for _ in range(100):
    if self.sql("select count(*) from pg_stat_activity where wait_event='PgSleep' and application_name='pdv-cas-holder';")!='0':break
    time.sleep(.01)
   started=time.monotonic();self.sql("update pdv_legal_sale_records set cancelled_units=1,has_item_cancellation=true;");self.assertGreater(time.monotonic()-started,.5)
   self.assertEqual(self.sql('select reconciliation is null and reconciliation_digest is null from pdv_temporal_sessions;'),'t');self.assertEqual(self.sql('select count(*) from pdv_temporal_reconciliations;'),'1')
  finally:holder.wait(timeout=10);holder.stdout.close();holder.stderr.close()
 def test_benchmark_legacy_loop_3000_items_300_retained_sessions(self):
  self.sql(''.join(self.session(n) for n in range(1000,1299)))
  self.assertEqual(self.sql(self.commit()),'t');self.sql(self.sale())
  started=time.monotonic()
  self.sql(f"do $$ begin for n in 1..3000 loop insert into pdv_legal_sale_items(organization_id,branch_code,terminal_id,sale_id,line_position,quantity) values('{uid(1)}','37766','8CFE728B0857','synthetic-sale',n,1); end loop;end $$;")
  elapsed=time.monotonic()-started
  self.assertEqual(self.sql('select count(*) from pdv_legal_sale_items;'),'3000');self.assertEqual(self.sql('select count(*) from pdv_temporal_sessions where reconciliation is not null;'),'0')
  print(f'BENCHMARK synthetic 3000 one-item INSERT statements / 300 retained sessions: {elapsed:.3f}s incl docker/psql; not production capacity')
 def test_version_private_and_reapply(self):
  self.assertTrue(self.sql('show server_version;').startswith('17.6'))
  a=self.load();self.assertEqual(a['context']['crossZone']['snapshot'],'atomic');self.assertFalse(a['context']['crossZone']['multipleBindings'])
  self.assertEqual(self.sql(self.commit()),'t');self.sql((ROOT/'supabase/migrations'/MIGRATION).read_text());self.assertEqual(self.sql('select count(*) from pdv_temporal_reconciliations;'),'1')
  p=self.sql(f"set role authenticated;select pdv_temporal_load_reconciliation_v2('{uid(1)}','{uid(3)}');",True);self.assertNotEqual(p.returncode,0)
  self.assertEqual(self.sql(f"select pdv_temporal_load_reconciliation_v2('{uid(99)}','{uid(3)}') is null;"),'t')
 def test_binding_insert_fences_old_snapshot(self):
  old=self.load()['fingerprint'];self.sql(self.binding(8,6,'FC77706E2048'));self.assertEqual(self.sql(self.commit(old)),'f');self.assertTrue(self.load()['context']['crossZone']['multipleBindings']);self.assertEqual(self.sql(self.commit()),'t')
 def test_legacy_commit_cannot_bypass_dual_zone_gate(self):
  old=json.loads(self.sql(f"select pdv_temporal_load_reconciliation('{uid(1)}','{uid(3)}');"))['fingerprint']
  self.assertEqual(self.sql(f"select pdv_temporal_commit_reconciliation('{uid(1)}','{uid(3)}','{old}',{js(self.result)});"),'t')
  self.sql(self.binding(8,6,'FC77706E2048'))
  self.assertEqual(self.sql(f"select pdv_temporal_commit_reconciliation('{uid(1)}','{uid(3)}','{old}',{js(self.result)});"),'f')
 def test_v1_v2_single_zone_equivalence_and_mixed_concurrency(self):
  old=json.loads(self.sql(f"select pdv_temporal_load_reconciliation('{uid(1)}','{uid(3)}');"))['fingerprint']
  legacy=f"select pdv_temporal_commit_reconciliation('{uid(1)}','{uid(3)}','{old}',{js(self.result)});"
  self.assertEqual(self.sql(legacy),'t');before=self.sql('select reconciliation from pdv_temporal_sessions;')
  self.assertEqual(self.sql(self.commit()),'t');self.assertEqual(self.sql('select reconciliation from pdv_temporal_sessions;'),before)
  with concurrent.futures.ThreadPoolExecutor(4) as pool:self.assertEqual(list(pool.map(self.sql,[legacy,self.commit(),legacy,self.commit()])),['t']*4)
  self.assertEqual(self.sql("select bool_and(not prosecdef) from pg_proc where proname in ('pdv_temporal_load_reconciliation_v2','pdv_temporal_commit_reconciliation_v2');"),'t')
  self.assertEqual(self.sql("select has_function_privilege('anon','public.pdv_temporal_commit_reconciliation_v2(uuid,uuid,text,jsonb)','execute');"),'f')
 def test_peer_and_ignore_changes_fence_snapshot(self):
  old=self.load()['fingerprint'];self.sql(self.session(30,6,'FC77706E2048'));self.assertEqual(self.sql(self.commit(old)),'f');self.assertEqual(len(self.load()['context']['crossZone']['peers']),1)
  old=self.load()['fingerprint'];self.sql(f"insert into camera_zones values('{uid(90)}','{uid(1)}','{uid(4)}','[]','ignore');");self.assertEqual(self.sql(self.commit(old)),'f')
 def test_multi_quantities_cannot_bypass_guard(self):
  self.sql(self.binding(8,6,'FC77706E2048'));self.assertEqual(self.sql(self.commit(result={**self.result,'observedUnits':1})),'f');self.assertEqual(self.sql(self.commit(result={**self.result,'status':'matched'})),'f');self.assertEqual(self.sql(self.commit()),'t')
 def test_concurrent_idempotent_commit_and_rollback(self):
  sql=self.commit()
  with concurrent.futures.ThreadPoolExecutor(2) as pool:self.assertEqual(list(pool.map(lambda _:self.sql(sql),range(2))),['t','t'])
  self.assertEqual(self.sql('select count(*) from pdv_temporal_reconciliations;'),'1')
  self.sql('delete from pdv_temporal_reconciliations;update pdv_temporal_sessions set reconciliation_digest=null,reconciliation_revision=0;')
  self.sql('begin;'+self.commit()+'rollback;');self.assertEqual(self.sql('select count(*) from pdv_temporal_reconciliations;'),'0')
 def test_capacity_never_truncates_peers(self):
  for n in range(30,39):self.sql(self.session(n,6,'FC77706E2048'))
  self.assertEqual(self.sql(f"select pdv_temporal_load_reconciliation_v2('{uid(1)}','{uid(3)}') is null;"),'t')
 def test_commit_lock_timeout_aborts_without_success_or_history(self):
  command=self.commit()
  p=subprocess.Popen(DOCKER+['exec','-i',self.name,'psql','-h','127.0.0.1','-U','postgres','-XqAt','-v','ON_ERROR_STOP=1'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
  p.stdin.write(f"set application_name='pdv-camera-holder';begin;select id from cameras where id='{uid(2)}' for update;select pg_sleep(3);commit;");p.stdin.close()
  try:
   found=False
   for _ in range(100):
    if self.sql("select count(*) from pg_stat_activity where wait_event='PgSleep' and application_name='pdv-camera-holder';")!='0':found=True;break
    time.sleep(.01)
   self.assertTrue(found);started=time.monotonic();r=self.sql(command,True);elapsed=time.monotonic()-started
   self.assertNotEqual(r.returncode,0);self.assertIn('lock timeout',r.stderr);self.assertGreaterEqual(elapsed,1.8);self.assertLess(elapsed,3)
   self.assertEqual(self.sql('select count(*) from pdv_temporal_reconciliations;'),'0')
  finally:
   p.wait(timeout=10);p.stdout.close();p.stderr.close()
 def test_parent_locks_fence_phantom_binding_zone_and_session_inserts(self):
  # Hold real v2 locks after a successful commit; no test-only SQL hooks.
  command=self.commit()+"select pg_sleep(3);"
  p=subprocess.Popen(DOCKER+['exec','-i',self.name,'psql','-h','127.0.0.1','-U','postgres','-XqAt','-v','ON_ERROR_STOP=1'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
  p.stdin.write("set application_name='pdv-cross-hold';begin;"+command+'commit;');p.stdin.close()
  try:
   found=False
   for _ in range(100):
    if self.sql("select count(*) from pg_stat_activity where wait_event='PgSleep' and application_name='pdv-cross-hold';")!='0':found=True;break
    time.sleep(.01)
   self.assertTrue(found,'holder must reach real lock-holding transaction before contenders')
   for sql in [self.binding(8,6,'FC77706E2048'),f"insert into camera_zones values('{uid(90)}','{uid(1)}','{uid(4)}','[]','ignore');",self.session(30,6,'FC77706E2048'),f"update pdv_legal_camera_bindings set terminal_id='FC77706E2048' where id='{uid(7)}';"]:
    error=self.sql("set lock_timeout='100ms';"+sql,True);self.assertNotEqual(error.returncode,0,sql);self.assertIn('lock timeout',error.stderr)
  finally:
   p.wait(timeout=10);p.stdout.close();p.stderr.close()
if __name__=='__main__':unittest.main(verbosity=2)

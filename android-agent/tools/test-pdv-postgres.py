#!/usr/bin/env python3
"""Native PG17.6 functional migration test. Synthetic dependency schema, NOT a production clone."""
import concurrent.futures, datetime, hashlib, json, pathlib, subprocess, time, unittest, uuid
ROOT=pathlib.Path(__file__).resolve().parents[2];NAME='monitoria-android-pdv-'+uuid.uuid4().hex[:10]
IMAGE='postgres@sha256:ef257d85f76e48da1c64832459b59fcaba1a4dac97bf5d7450c77753542eee94'
def docker(*args,stdin=None,check=True):
 p=subprocess.run(['docker','--host=unix:///var/run/docker.sock',*args],input=stdin,text=True,capture_output=True)
 if check and p.returncode:raise RuntimeError(p.stderr)
 return p
def sql(s,check=True):return docker('exec','-i',NAME,'psql','-h','127.0.0.1','-XqAt','-U','postgres','-v','ON_ERROR_STOP=1',stdin=s,check=check)
def lit(v):return "'"+str(v).replace("'","''")+"'"
org='11111111-1111-4111-8111-111111111111';other='22222222-2222-4222-8222-222222222222';site='33333333-3333-4333-8333-333333333333';camera='55555555-5555-4555-8555-555555555555';agent='77777777-7777-4777-8777-777777777777';capture='88888888-8888-4888-8888-888888888888';zone='99999999-9999-4999-8999-999999999999';profile='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';stream='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
def packet(index=0):
 sid=str(uuid.uuid4());start=time.time()-10
 seq={'version':1,'organizationId':org,'cameraId':camera,'sessionId':sid,'zoneId':zone,'branchId':'37766','terminalId':'8CFE728B0857','startedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(start)),'endedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(start+1)),'clock':{'status':'unverified','offsetSeconds':0,'uncertaintyMs':None},'coverage':{'sessionComplete':False,'maximumGapMs':1000},'frames':[]}
 frames=[]
 for n in range(2):
  fid=str(uuid.uuid4());seq['frames'].append({'evidenceId':fid,'sequence':n,'offsetMs':1000*n});frames.append({'evidenceId':fid,'sha256':'a'*64,'storagePath':f'{org}/{sid}/{fid}/'+('a'*64)+'.jpg','byteSize':8})
 context={'sourceTiming':{'status':'reported_unverified','source':'surface_texture','frames':[{'evidenceId':f['evidenceId'],'sha256':f['sha256'],'sourcePtsNs':str(n*1000000000+1)} for n,f in enumerate(frames)]},'captureSessionId':capture,'streamId':stream,'scopeRevision':'c'*64,'windowIndex':index,'previousSequenceId':None,'monotonicStartMs':100,'monotonicEndMs':1100,'closeReason':'quiet','captureGapReason':None,'continuousFromPrevious':False}
 return sid,seq,frames,context
def reserve(p):
 sid,seq,frames,ctx=p;return sql(f"set role service_role;select pdv_temporal_reserve_upload('{org}','{sid}','{'d'*64}',{sum(f['byteSize'] for f in frames)},{lit(json.dumps(frames))}::jsonb);").stdout.strip()
def register(p,sha='e'*64,organization=org):
 sid,seq,frames,ctx=p
 args=[organization,agent,camera,capture,sid,'d'*64,json.dumps(seq),json.dumps(frames),sha,json.dumps(ctx)]
 return sql('set role service_role;select android_pdv_register_sequence('+','.join(map(lit,args))+');',check=False)
class Cases(unittest.TestCase):
 def setUp(self):
  sql('truncate android_pdv_sequence_receipts,pdv_temporal_sessions,pdv_temporal_upload_reservations,pdv_temporal_ai_attempts cascade;')
  sql(f"update pdv_temporal_gates set enabled=true,daily_analysis_limit=4;update pdv_temporal_global_budget set daily_analysis_limit=6;update android_agent_project_authorizations set enabled=true,expires_at=now()+interval '1 day';update agents set status='online';update agent_cameras set enabled=true;update capture_sessions set ended_at=null;")
 def test_pg176(self):self.assertTrue(sql('show server_version').stdout.startswith('17.6'))
 def test_durable_and_replay(self):
  p=packet();self.assertEqual(reserve(p),'t');self.assertEqual(register(p).stdout.strip(),'t');self.assertEqual(register(p).stdout.strip(),'t');self.assertEqual(sql('select count(*) from android_pdv_sequence_receipts').stdout.strip(),'1')
 def test_payload_conflict_does_not_change_receipt(self):
  p=packet();reserve(p);register(p);r=register(p,'f'*64);self.assertNotEqual(r.returncode,0);self.assertEqual(sql('select body_sha256 from android_pdv_sequence_receipts').stdout.strip(),'e'*64)
 def test_duplicate_stream_window_rollback_no_worker_eligible_orphan(self):
  p=packet();q=packet();reserve(p);reserve(q);self.assertEqual(register(p).stdout.strip(),'t');self.assertNotEqual(register(q).returncode,0);self.assertEqual(sql('select count(*) from pdv_temporal_sessions').stdout.strip(),'1');self.assertEqual(sql(f"select count(*) from pdv_temporal_sessions where session_id='{q[0]}'").stdout.strip(),'0')
 def test_concurrent_dedup(self):
  packets=[packet() for _ in range(12)]
  for p in packets:reserve(p)
  with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:results=list(pool.map(register,packets))
  self.assertEqual(sum(r.stdout.strip()=='t' for r in results),1);self.assertEqual(sql('select count(*) from pdv_temporal_sessions').stdout.strip(),'1')
 def test_expired_policy_rejects_new_registration_rolls_back(self):
  p=packet();reserve(p);sql("update android_agent_project_authorizations set expires_at=now()-interval '1 second',created_at=now()-interval '2 days'");self.assertNotEqual(register(p).returncode,0);self.assertEqual(sql('select count(*) from pdv_temporal_sessions').stdout.strip(),'0')
 def test_revoked_agent_camera_capture_deny(self):
  for statement in ["update agents set status='disabled'","update agent_cameras set enabled=false","update capture_sessions set ended_at=now()-interval '5 minutes'"]:
   self.setUp();p=packet();reserve(p);sql(statement);self.assertNotEqual(register(p).returncode,0);self.assertEqual(sql('select count(*) from pdv_temporal_sessions').stdout.strip(),'0')
 def test_foreign_tenant_never_registers(self):
  p=packet();reserve(p);self.assertEqual(register(p,organization=other).stdout.strip(),'f');self.assertEqual(sql('select count(*) from pdv_temporal_sessions').stdout.strip(),'0')
 def test_transaction_rollback(self):
  p=packet();reserve(p);sid,seq,frames,ctx=p;args=[org,agent,camera,capture,sid,'d'*64,json.dumps(seq),json.dumps(frames),'e'*64,json.dumps(ctx)]
  sql('begin;set local role service_role;select android_pdv_register_sequence('+','.join(map(lit,args))+');rollback;');self.assertEqual(sql('select count(*) from android_pdv_sequence_receipts').stdout.strip(),'0');self.assertEqual(sql('select count(*) from pdv_temporal_sessions').stdout.strip(),'0')
 def test_browser_acl_no_receipt_or_rpc_access(self):
  for role in ['anon','authenticated']:
   self.assertNotEqual(sql(f'set role {role};select * from android_pdv_sequence_receipts;',check=False).returncode,0)
   self.assertNotEqual(sql(f"set role {role};select android_pdv_commit_receipt(null,null,null,null,null,null,null);",check=False).returncode,0)
 def test_optional_cpu_rpc_off_and_temporal_claim_execute_real_schema(self):
  self.assertEqual(sql(f"set role service_role;select pdv_visual_load_calibration('{org}','{camera}','{zone}','37766','8CFE728B0857',ARRAY['{camera}']::uuid[]);").returncode,0)
  p=packet();reserve(p);register(p);self.assertTrue(sql(f"set role service_role;select token from pdv_temporal_claim('{org}','{p[0]}','{'d'*64}');").stdout.strip())
 def test_max64_images_and_source_context_fit_atomic_contract(self):
  p=packet();sid,seq,frames,ctx=p;raw=bytearray(40000);raw[:3]=bytes([255,216,255]);raw[-2:]=bytes([255,217]);digest=hashlib.sha256(raw).hexdigest();frames.clear();seq['frames'].clear()
  for n in range(64):
   fid=str(uuid.uuid4());seq['frames'].append({'evidenceId':fid,'sequence':n,'offsetMs':n*250});frames.append({'evidenceId':fid,'sha256':digest,'storagePath':f'{org}/{sid}/{fid}/{digest}.jpg','byteSize':40000})
  start=datetime.datetime.fromisoformat(seq['startedAt'].replace('Z','+00:00'));seq['endedAt']=(start+datetime.timedelta(milliseconds=15750)).isoformat().replace('+00:00','Z');seq['coverage']['maximumGapMs']=250;ctx['monotonicEndMs']=ctx['monotonicStartMs']+15750
  ctx['sourceTiming']['frames']=[{'evidenceId':f['evidenceId'],'sha256':digest,'sourcePtsNs':str(n*250000000+1)} for n,f in enumerate(frames)]
  self.assertGreater(len(json.dumps(ctx)),4096);self.assertLess(len(json.dumps(ctx)),16384);self.assertEqual(reserve(p),'t');self.assertEqual(register(p).stdout.strip(),'t');self.assertEqual(sql("select jsonb_array_length(context->'sourceTiming'->'frames') from android_pdv_sequence_receipts").stdout.strip(),'64')
 def test_budget_zero_cannot_call_provider(self):
  p=packet();reserve(p);register(p);sql('update pdv_temporal_global_budget set daily_analysis_limit=0');self.assertEqual(sql(f"set role service_role;select token from pdv_temporal_claim('{org}','{p[0]}','{'d'*64}');").stdout.strip(),'');self.assertEqual(sql('select count(*) from pdv_temporal_ai_attempts').stdout.strip(),'0')
 def test_unknown_attempt_remains_consumed_after_lease_expiry(self):
  p=packet();reserve(p);register(p);sql('update pdv_temporal_gates set daily_analysis_limit=1');query=f"set role service_role;select token from pdv_temporal_claim('{org}','{p[0]}','{'d'*64}');";self.assertTrue(sql(query).stdout.strip());sql("update pdv_temporal_sessions set leased_until=now()-interval '1 second'");self.assertEqual(sql(query).stdout.strip(),'');self.assertEqual(sql('select count(*) from pdv_temporal_ai_attempts').stdout.strip(),'1')
 def test_concurrent_paid_attempt_one_per_org_and_global_cap(self):
  p=packet();reserve(p);register(p);query=f"set role service_role;select token from pdv_temporal_claim('{org}','{p[0]}','{'d'*64}');"
  with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:results=list(pool.map(lambda _:sql(query).stdout.strip(),range(12)))
  self.assertEqual(sum(bool(r) for r in results),1);self.assertEqual(sql('select count(*) from pdv_temporal_ai_attempts').stdout.strip(),'1')
 def test_deleted_organization_does_not_reset_global_unknown_attempt(self):
  new_org=str(uuid.uuid4());new_camera=str(uuid.uuid4());new_session=str(uuid.uuid4());p=packet();reserve(p);register(p)
  sql(f"insert into organizations values('{new_org}');insert into cameras(id,organization_id,name) values('{new_camera}','{new_org}','Synthetic budget only');insert into pdv_temporal_gates(organization_id,enabled,daily_analysis_limit) values('{new_org}',true,1);insert into pdv_temporal_sessions(organization_id,session_id,camera_id,digest,sequence,frames) values('{new_org}','{new_session}','{new_camera}','{'d'*64}','{{}}','[{{}},{{}}]');update pdv_temporal_global_budget set daily_analysis_limit=1;")
  self.assertTrue(sql(f"set role service_role;select token from pdv_temporal_claim('{new_org}','{new_session}','{'d'*64}');").stdout.strip());sql(f"delete from organizations where id='{new_org}';")
  self.assertEqual(sql('select count(*) from pdv_temporal_ai_attempts').stdout.strip(),'1');self.assertEqual(sql(f"set role service_role;select token from pdv_temporal_claim('{org}','{p[0]}','{'d'*64}');").stdout.strip(),'')
 def test_conflicting_receipt_never_replaces_owner(self):
  p=packet();reserve(p);register(p);before=sql('select md5(row_to_json(r)::text) from android_pdv_sequence_receipts r').stdout
  p[3]['streamId']=str(uuid.uuid4());self.assertNotEqual(register(p).returncode,0);self.assertEqual(sql('select md5(row_to_json(r)::text) from android_pdv_sequence_receipts r').stdout,before)
if __name__=='__main__':
 docker('run','-d','--network','none','--name',NAME,'-e','POSTGRES_HOST_AUTH_METHOD=trust',IMAGE)
 try:
  for _ in range(100):
   if docker('exec',NAME,'pg_isready','-h','127.0.0.1','-U','postgres',check=False).returncode==0:break
   time.sleep(.1)
  sql((ROOT/'android-agent/tools/postgres-fixture.sql').read_text())
  sql('''create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(bucket_id text);alter table storage.objects enable row level security;
create table operational_sessions(id uuid primary key,organization_id uuid,camera_id uuid,ended_at timestamptz);
create table camera_profiles(id uuid primary key,organization_id uuid,camera_id uuid,is_active boolean);create table camera_zones(id uuid primary key,organization_id uuid,camera_profile_id uuid,polygon jsonb);
create table storage_assets(id uuid primary key,organization_id uuid,camera_id uuid,kind text,status text,deleted_at timestamptz,expires_at timestamptz,content_sha256 text);
create table pdv_legal_camera_bindings(organization_id uuid,camera_id uuid,zone_id uuid,branch_code text,terminal_id text,status text);
create table capture_sessions(id uuid primary key,organization_id uuid,camera_id uuid,agent_id uuid,started_at timestamptz,ended_at timestamptz);
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO service_role;
''')
  migrations=['20260828195500_repair_pairing_preserves_cameras.sql','20261018152120_agent_v104_installation_proof.sql','20261020193837_android_private_agent_authorization_off.sql','20261027190220_pdv_visual_queue_off.sql','20261028013121_pdv_visual_calibration_off.sql','20261028134816_pdv_temporal_sessions_off.sql','20261028190243_pdv_temporal_reconciliation_off.sql','20261030180410_android_pdv_temporal_receipts_off.sql']
  # Sale history is required by real reconciliation RPCs; use the unchanged schema migration.
  sql((ROOT/'supabase/migrations/20261016020000_pdv_legal_minimal_storage_off.sql').read_text())
  # These frozen October fixtures were deliberately removed from Supabase's
  # executable migration directory when Android was integrated into main.
  # Rehearse the exact historical contracts in this throwaway PG17 container
  # without ever making legacy OFF scripts deployable via db push.
  frozen=set(["20261027190220_pdv_visual_queue_off.sql","20261028013121_pdv_visual_calibration_off.sql","20261028134816_pdv_temporal_sessions_off.sql","20261028190243_pdv_temporal_reconciliation_off.sql","20261030180410_android_pdv_temporal_receipts_off.sql"])
  for m in migrations:
   prefix='android-agent/tools/fixtures/pdv-temporal-legacy' if m in frozen else 'supabase/migrations'
   sql((ROOT/prefix/m).read_text())
  sql(f"insert into agents(id,organization_id,site_id,name,status,android_private) values('{agent}','{org}','{site}','Synthetic Android','online',true);insert into android_agent_project_authorizations(id,organization_id,site_id,enabled,expires_at,camera_ids) values('{agent}','{org}','{site}',true,now()+interval '1 day',ARRAY['{camera}']::uuid[]);insert into agent_installation_keys(agent_id,key_id,public_key_pem,installation_platform,android_authorization_id) values('{agent}','{'a'*64}','-----BEGIN PUBLIC KEY-----'||repeat('A',60)||'-----END PUBLIC KEY-----','android','{agent}');insert into agent_cameras values('{agent}','{camera}',true,now());insert into capture_sessions values('{capture}','{org}','{camera}','{agent}',now()-interval '1 hour',null);insert into camera_profiles values('{profile}','{org}','{camera}',true);insert into camera_zones values('{zone}','{org}','{profile}','[{{\"x\":0,\"y\":0}},{{\"x\":1,\"y\":0}},{{\"x\":0,\"y\":1}}]');insert into pdv_legal_camera_bindings(organization_id,camera_id,zone_id,branch_code,terminal_id,status) values('{org}','{camera}','{zone}','37766','8CFE728B0857','draft');update android_agent_project_authorizations set pdv_camera_id='{camera}';insert into pdv_temporal_gates(organization_id,enabled) values('{org}',true);")
  unittest.main()
 finally:docker('rm','-f',NAME,check=False)

"""Real synthetic-only Auth/PostgREST/Storage + two Next runtimes; NEVER accepts a remote DSN.
Requires Docker, Node 22 toolchain/npm deps and psycopg[binary]==3.2.10.
Inputs are read-only catalog exports, not customer rows. No paid provider credentials propagated.
Reports names/booleans/latencies only. Always removes this harness's containers and credentials.
"""
import argparse,importlib.util,json,os,signal,subprocess,sys,time,urllib.request
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];FIX=ROOT/'scripts/fixtures/assistant-local-smoke-v3';OUT=ROOT/'work/real-smoke'
spec=importlib.util.spec_from_file_location('native',ROOT/'scripts/validate-assistant-hybrid-v3-native.py');native=importlib.util.module_from_spec(spec);spec.loader.exec_module(native)
parser=argparse.ArgumentParser();parser.add_argument('--input',required=True,help='Local metadata-only directory, including observed-storage-policies.json');parser.add_argument('--https-checkpoint',action='store_true');args=parser.parse_args()
source=(ROOT/args.input).resolve()
if not source.is_relative_to(ROOT/'work'):raise ValueError('catalog_must_be_local_scratch')
for name in ['remote-history.json','remote-catalog.json','remote-functions.json','remote-sequences.json','remote-platform.json','remote-role-metadata.json','observed-storage-policies.json']:
 if not (source/name).is_file():raise ValueError('catalog_input_missing:'+name)
assert len(json.loads((source/'remote-history.json').read_text()))==153
# Refuse collisions, never remove somebody else's running stack.
containers=['monitoria-real-smoke-'+s for s in ['db','auth','rest','storage']]
existing=set(native.docker('ps','-a','--format','{{.Names}}').stdout.splitlines())
if existing.intersection(containers):raise ValueError('owned_harness_names_already_running_stop_explicitly')
if 'monitoria-real-smoke' in native.docker('network','ls','--format','{{.Name}}').stdout.splitlines():raise ValueError('owned_network_already_exists')
for port in [3000,3001,54321]+([3443] if args.https_checkpoint else []):
 import socket
 with socket.socket() as s:
  s.bind(('127.0.0.1',port))
OUT.mkdir(parents=True,exist_ok=True)
# Failed runs must not leave old PASS artifacts masquerading as this run.
for path in [*OUT.glob('*report.json')]:path.unlink(missing_ok=True)
env=dict(os.environ)
for key in list(env):
 if key.startswith(('OPENAI','MONITORIA_ASSISTANT','MONITORIA_HYBRID','MONITORIA_EMBEDDING','RESEND','VERCEL')):env.pop(key,None)
env['MONITORIA_LOCAL_CATALOG']=str(source)
if args.https_checkpoint:env['MONITORIA_LOCAL_HTTPS_CHECKPOINT']='true'
processes=[];logs=[]
def run(name,*argv):
 with (OUT/(name+'.log')).open('w') as log:
  result=subprocess.run(argv,cwd=ROOT,env=env,stdout=log,stderr=subprocess.STDOUT)
 if result.returncode:raise RuntimeError('local_stage_failed:'+name+'; inspect private scratch log locally')
def start(name,*argv):
 log=(OUT/(name+'.log')).open('w');logs.append(log)
 p=subprocess.Popen(argv,cwd=ROOT,env=env,stdout=log,stderr=subprocess.STDOUT,start_new_session=True);processes.append(p);return p
def wait_http(path):
 for _ in range(200):
  try:
   with urllib.request.urlopen(path,timeout=1) as response:
    if response.status<500:return
  except Exception:pass
  time.sleep(.2)
 raise RuntimeError('local_service_not_ready')
def ts(name,*args):run(name+('-'+args[0] if args else ''),'npx','--yes','--package=node@22','--call','node --import tsx '+str(FIX/(name+'.ts'))+' '+ ' '.join(args))
def pace_queries():
 # Respect the REAL canonical limiter. Never delete/reset buckets or raise limits.
 import psycopg
 with psycopg.connect(host=str(OUT/'socket'),dbname='postgres',user='postgres') as c:
  remaining=c.execute("select greatest(0,extract(epoch from(max(window_started_at)+interval '60 seconds'-clock_timestamp()))) from private.api_rate_limit_buckets where scope='assistant-query'").fetchone()[0]
 deadline=time.monotonic()+float(remaining)+1
 while time.monotonic()<deadline:time.sleep(min(1,deadline-time.monotonic()))
 ts('refresh-fixtures') # Auth JWT TTL is 120s; refresh real credentials after waiting.
try:
 run('setup',sys.executable,str(FIX/'setup.py'))
 start('gateway',sys.executable,str(FIX/'gateway.py'))
 wait_http('http://127.0.0.1:54321/auth/v1/health')
 # Storage's own migrations must exist before product policies are restored.
 import psycopg
 for _ in range(200):
  with psycopg.connect(host=str(OUT/'socket'),dbname='postgres',user='monitoria_test_admin') as c:
   ready=c.execute("select to_regprocedure('storage.allow_any_operation(text[])') is not null and to_regclass('auth.mfa_factors') is not null").fetchone()[0]
  if ready:break
  time.sleep(.2)
 else:raise RuntimeError('real_platform_migrations_not_ready')
 run('restore',sys.executable,str(FIX/'restore.py'))
 ts('auth-fixtures');run('seed',sys.executable,str(FIX/'seed.py'));ts('storage-fixtures');run('followup-seed',sys.executable,str(FIX/'followup-seed.py'))
 run('web-build-runner',sys.executable,str(FIX/'start-web.py'),'build')
 # Build exceeds actual Auth JWT TTL, ensuring original JWT is expired naturally.
 # Wait natural expiry plus PostgREST JWT validation grace (30 s), with 5 s margin.
 users=json.loads((OUT/'auth-fixtures.json').read_text());import base64
 expiry=max(json.loads(base64.urlsafe_b64decode(u['session']['access_token'].split('.')[1]+'=='))['exp'] for u in users.values())
 while time.time()<=expiry+35:time.sleep(min(1,expiry+36-time.time()))
 start('standard-web',sys.executable,str(FIX/'start-web.py'),'3000');start('vip-web',sys.executable,str(FIX/'start-web.py'),'3001')
 wait_http('http://127.0.0.1:3000/');wait_http('http://127.0.0.1:3001/')
 ts('refresh-fixtures');ts('compatibility-checks','old');pace_queries()
 run('apply-local-bundle',sys.executable,str(FIX/'apply-local-bundle.py'));ts('compatibility-checks','v3');pace_queries()
 ts('direct-storage')
 if args.https_checkpoint:
  run('https-checkpoint',sys.executable,str(FIX/'https-checkpoint.py'));pace_queries()
 ts('run-integrated');pace_queries();ts('followup-checks');pace_queries();ts('lexical-checks');run('retention-checks',sys.executable,str(FIX/'retention-checks.py'))
 with psycopg.connect(host=str(OUT/'socket'),dbname='postgres',user='postgres') as c:
  assert c.execute('select enabled,backfill_enabled,automatic_enrollment from private.assistant_embedding_control_v3').fetchone()[0:3]==(False,False,False)
  assert c.execute('select count(*) from public.event_embeddings').fetchone()[0]==0
 metadata={'syntheticOnly':True,'realPlatform':True,'compatibilitySchemas':[153,156],'paidCalls':0,'controlsOff':True,'image':'generated 1x1 PNG','images':{'postgres':native.IMAGE,'auth':'supabase/gotrue@sha256:c0c25187a6b835e65a6f6e6c6b39d090e832d40e6de5186f2c038e0411944232','storage':'supabase/storage-api@sha256:f1546fac6d1c7e345428ac904bfaa7be7cecd50a1f549fe1cf38c628a7b15c85','postgrest':'postgrest/postgrest:v13.0.7'},'limitations':['HTTPS checks validate TLS and cookie attributes, not browser SameSite enforcement or actual Vercel deployment' if args.https_checkpoint else 'loopback HTTP cannot prove Secure/SameSite canonical-domain browser behavior','platform services are pinned local releases, not exact hosted Supabase services','catalog captured previously; history rechecked, not full recapture','signed bearer URLs remain valid until bounded TTL after revocation','plain PG17 lacks hosted supautils.policy_grants: temporary LOCAL-only Storage owner membership used for DDL and revoked before smoke']}
 (OUT/'runtime-report.json').write_text(json.dumps(metadata,indent=2)+'\n')
 print('Actual isolated Standard/VIP integration passed; no production operation or paid provider call.')
finally:
 try:
  for p in reversed(processes):
   try:
    os.killpg(p.pid,signal.SIGTERM)
    try:p.wait(timeout=10)
    except subprocess.TimeoutExpired:os.killpg(p.pid,signal.SIGKILL);p.wait()
   except ProcessLookupError:pass
  for log in logs:log.close()
  # Only names absent before this harness began; tolerate partial setup failures.
  existing=set(native.docker('ps','-a','--format','{{.Names}}').stdout.splitlines())
  owned=[name for name in containers if name in existing]
  if owned:native.docker('rm','-f','-v',*owned)
  if 'monitoria-real-smoke' in native.docker('network','ls','--format','{{.Name}}').stdout.splitlines():native.docker('network','rm','monitoria-real-smoke')
 finally:
  for path in [OUT/'keys.json',OUT/'auth-fixtures.json',*OUT.glob('*.env')]:path.unlink(missing_ok=True)

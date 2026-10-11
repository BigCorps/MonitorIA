"""Disposable native PG17/pgvector validation. No remote DSN, production or API access.
Requires Python 3 + psycopg[binary]==3.2.10 and local Docker. Outputs synthetic
measurements/EXPLAIN only. Stops at the first historical schema replay error;
never repairs, skips or rewrites an old migration to claim a complete schema.
"""
from __future__ import annotations
import argparse, concurrent.futures, json, math, os, re, subprocess, time, unicodedata
from pathlib import Path
import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]
IMAGE = 'pgvector/pgvector@sha256:feb68f4f15446397d8cac7f4fe48fe4586de83160d1fc48b46283312d1a33966'
MIGRATION = ROOT / 'supabase/migrations/20261010190245_assistant_hybrid_search_v3.sql'
BASE_SHA = '6584e0094faf29a06315b799b5e4acb59655310a'
def uid(n): return f'10000000-0000-4000-8000-{n:012d}'
ORG, OTHER_ORG, USER, OTHER_USER, CAM, STOCK, SITE, OTHER_SITE = map(uid,[900,901,902,903,910,911,920,921])
def vector(axis=0): return json.dumps([1 if i==axis else 0 for i in range(768)])
def percentile(values,p): return sorted(values)[min(len(values)-1,math.ceil(len(values)*p)-1)]
def docker(*args, **kwargs):
    env=dict(os.environ)
    for key in ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH']:env.pop(key,None)
    return subprocess.run(['docker','--host=unix:///var/run/docker.sock',*args],env=env,check=True,capture_output=True,text=True,**kwargs)
def connect(socket,database):return psycopg.connect(host=str(socket),dbname=database,user='postgres',autocommit=True)
def identity(c,role='authenticated',user=USER,aal='aal2',client=None):
    c.execute('reset role')
    claims={'sub':user,'aal':aal,'role':role}
    if client:claims['client_id']=client
    c.execute("select set_config('request.jwt.claims',%s,false)",[json.dumps(claims)])
    c.execute(sql.SQL('set role {}').format(sql.Identifier(role)))
def search(c,overrides=None):
    args={'p_organization_id':ORG,'p_from':'2026-10-09T00:00:00Z','p_to':'2026-10-10T00:00:00Z','p_query':'entrega','p_limit':50,**(overrides or {})}
    if args.get('p_embedding') is not None and 'p_semantic_query' not in args:args['p_semantic_query']=args.get('p_query')
    # psycopg binds Python floats as float8; the canonical RPC accepts numeric.
    placeholders=sql.SQL(',').join(sql.SQL('{} => %s'+('::numeric' if k=='p_min_confidence' else '')).format(sql.Identifier(k)) for k in args)
    return c.execute(sql.SQL('select public.assistant_hybrid_event_search_v3({})').format(placeholders),list(args.values())).fetchone()[0]
def assert_denied(c,role='authenticated',user=USER,aal='aal2',client=None):
    identity(c,role,user,aal,client)
    try:search(c)
    except psycopg.Error as e:assert e.sqlstate=='42501',str(e)
    else:raise AssertionError('expected authorization denial')

BOOTSTRAP = r'''
create role anon; create role authenticated; create role service_role bypassrls; create role supabase_auth_admin; create role authenticator;
create schema auth; create schema storage; create schema extensions;
create extension vector with schema extensions; create extension pgcrypto with schema extensions;
-- Keep public helper names qualified when pg_policies deparses historical policies.
set search_path=extensions;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}')$$;
create function auth.uid() returns uuid language sql stable as $$select nullif(auth.jwt()->>'sub','')::uuid$$;
create function auth.role() returns text language sql stable as $$select auth.jwt()->>'role'$$;
-- Platform dependencies only. Product schema/functions/policies come from Git migrations.
create table auth.users(id uuid primary key,email text,encrypted_password text,raw_user_meta_data jsonb default '{}',raw_app_meta_data jsonb default '{}',created_at timestamptz default now(),updated_at timestamptz default now(),email_confirmed_at timestamptz,confirmed_at timestamptz,last_sign_in_at timestamptz,role text,instance_id uuid,aud text,is_anonymous boolean default false);
create table auth.identities(id uuid primary key,user_id uuid,provider text,identity_data jsonb);
create table auth.mfa_factors(id uuid primary key,user_id uuid,factor_type text,status text);
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key,bucket_id text,name text,owner uuid,owner_id text,metadata jsonb);
alter table storage.objects enable row level security;
create function storage.foldername(text) returns text[] language sql immutable as $$select string_to_array($1,'/')$$;
-- Native fixture dependency mirrors Storage's operation helper; real service
-- integration uses the function installed by Storage itself.
create function storage.allow_any_operation(text[]) returns boolean language sql stable as $$
  select exists(select 1 from unnest($1) expected where
    regexp_replace(current_setting('storage.operation',true),'^storage\.','')=regexp_replace(expected,'^storage\.',''))
$$;
create publication supabase_realtime;
grant usage on schema auth,storage,extensions,public to anon,authenticated,service_role,supabase_auth_admin;
grant all on all tables in schema auth,storage to service_role,supabase_auth_admin;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant usage,select on sequences to service_role;
'''

def replay(socket):
    with connect(socket,'postgres') as c:c.execute('create database monitoria_schema')
    report={'applied':[],'complete':False,'platform':'synthetic Auth/Storage dependencies; no Supabase services'}
    with connect(socket,'monitoria_schema') as c:
        c.execute(BOOTSTRAP,prepare=False)
        for path in sorted((ROOT/'supabase/migrations').glob('20*.sql')):
            if path==MIGRATION:report['complete']=True;break
            try:c.execute(path.read_text(),prepare=False)
            except psycopg.Error as e:
                c.execute('rollback')
                report.update(failed=path.name,error=str(e),sqlstate=e.sqlstate)
                break
            report['applied'].append(path.name)
        else:report['complete']=True
    return report

def seed(c):
    identity(c,'postgres')
    c.execute("select set_config('request.jwt.claims','{\"role\":\"service_role\"}',false)")
    for user,org,slug in [(USER,ORG,'synthetic-review'),(OTHER_USER,OTHER_ORG,'synthetic-other')]:
        c.execute('insert into auth.users(id,email) values(%s,%s)',[user,slug+'@example.invalid'])
        c.execute('insert into public.organizations(id,name,slug,created_by) values(%s,%s,%s,%s)',[org,'Synthetic only',slug,user])
        c.execute('update private.user_auth_preferences set require_mfa=true where user_id=%s',[user])
    for site,org,name in [(SITE,ORG,'Centro'),(OTHER_SITE,ORG,'Filial'),(uid(922),OTHER_ORG,'Private synthetic')]:
        c.execute('insert into public.sites(id,organization_id,name) values(%s,%s,%s)',[site,org,name])
    for camera,org,site,name in [(CAM,ORG,SITE,'Entrada'),(STOCK,ORG,SITE,'Estoque'),(uid(912),OTHER_ORG,uid(922),'Private')]:
        c.execute('insert into public.cameras(id,organization_id,site_id,name) values(%s,%s,%s,%s)',[camera,org,site,name])
        c.execute("insert into public.camera_profiles(id,organization_id,camera_id,version,environment_description,monitoring_goals) values(%s,%s,%s,1,'Synthetic environment','[]')",[uid(int(camera[-12:])+30),org,camera])
    corpus=[(1,'Entrega de pacote na porta','delivery',0,'adult'),(2,'Recebimento de encomenda','delivery',0,'adult'),
      (3,'Objeto mochila retirado','object_removed',1,'child'),(4,'Pessoa adulta entrou','person_entry',2,'adult'),
      (5,'Objeto com texto infantil na caixa','object',1,'unknown'),(6,'Pessoa adolescente entrou','person_entry',2,'adolescent'),
      (7,'Entrega de pacote privada','delivery',0,None),(8,'Entrega de pacote vencida','delivery',0,None),
      (9,'Entrega de pacote excluída','delivery',0,None),(10,'Entrega na filial','delivery',0,None),
      (11,'Movimento incomum de pessoa','unusual_activity',2,None),(12,'Animal no portão','animal',3,None)]
    for n,text,kind,axis,age in corpus:
        org=OTHER_ORG if n==7 else ORG;camera=uid(912) if n==7 else STOCK if n==3 else CAM
        site=uid(922) if n==7 else OTHER_SITE if n==10 else SITE
        date=f'2026-10-{8 if n==10 else 9:02d}T{1 if n==11 else 14:02d}:00:00Z'
        payload={'headline':text,'people':[{'apparentAgeGroup':age,'apparentAgeGroupConfidence':.8}] if age else []}
        zones=[uid(931)] if n==3 else [uid(930)] if n in [1,2,4] else []
        c.execute('''insert into public.events(id,organization_id,camera_id,site_id,profile_id,profile_version,summary,primary_event_type,
          started_at,ended_at,expires_at,deleted_at,zone_ids,analyzed_payload,requires_review,after_confirmed_closing,confidence)
          values(%s,%s,%s,%s,%s,1,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,.9)''',
          [uid(n),org,camera,site,uid(int(camera[-12:])+30),text,kind,date,date,'2000-01-01' if n==8 else '2099-01-01',date if n==9 else None,zones,json.dumps(payload),n in [3,11],n==3])
        if age:c.execute('insert into public.event_people(event_id,organization_id,confidence) values(%s,%s,.8)',[uid(n),org])
        # Canonical visual-state AFTER INSERT derives closing from its own state.
        # This golden filter fixture models the final persisted closing verdict,
        # not an inference from text or a test of the visual-state processor.
        if n==3:c.execute('update public.events set after_confirmed_closing=true where id=%s',[uid(n)])
        if n not in [8,9]:store(c,uid(n),vector(axis))

def store(c,event,embedding):
    c.execute('''insert into public.event_embeddings(event_id,organization_id,model,dimensions,embedding,source_hash,text_version,expires_at)
      select id,organization_id,'text-embedding-3-small',768,%s,assistant_embedding_hash,2,expires_at from public.events where id=%s''',[embedding,event])

def benchmark(c,source,out,label,samples):
    noise=json.dumps([math.sin(i+1) for i in range(768)])
    identity(c,'postgres')
    c.execute('''insert into public.events(id,organization_id,camera_id,site_id,profile_id,profile_version,summary,primary_event_type,started_at,ended_at,expires_at,confidence,analyzed_payload)
      select ('20000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,%s,%s,%s,%s,1,'Registro neutro','scene_change','2026-10-09T14:00:00Z','2026-10-09T14:00:00Z','2099-01-01',.9,'{}' from generate_series(1,4000)i''',[ORG,CAM,SITE,uid(940)])
    c.execute('''insert into public.event_embeddings(event_id,organization_id,model,dimensions,embedding,source_hash,text_version,expires_at)
      select id,organization_id,'text-embedding-3-small',768,%s,assistant_embedding_hash,2,expires_at from public.events where id::text like '20000000-%%' ''',[noise])
    c.execute('analyze')
    identity(c)
    results={}
    for mode,params in [('probe',{}),('hybrid',{'p_embedding':vector()})]:
        times=[]
        for i in range(samples+5):
            start=time.perf_counter();res=search(c,params);elapsed=(time.perf_counter()-start)*1000
            if i>=5:times.append(elapsed)
        results[mode]={'p50Ms':percentile(times,.5),'p95Ms':percentile(times,.95),'samples':samples,'returned':res['returnedCount'],'coverage':res['embeddingCoverage']}
        # EXPLAIN the actual inner CTE, not an opaque PL/pgSQL Result node.
        core=source[source.index('  with scoped as '):source.index(' into v_result;')].strip()+';'
        literals={'p_organization_id':sql.Literal(ORG).as_string(c)+'::uuid','p_from':"'2026-10-09'::timestamptz",'p_to':"'2026-10-10'::timestamptz",
          'v_semantic_concepts':"array['entrega']::text[]",'p_embedding':sql.Literal(vector()).as_string(c)+'::extensions.vector' if mode=='hybrid' else 'null::extensions.vector',
          'p_camera_id':'null::uuid','p_site_id':'null::uuid','p_zone_id':'null::uuid','p_event_types':'null::text[]','p_apparent_age_group':'null::text',
          'p_after_confirmed_closing':'null::boolean','p_requires_review':'null::boolean','p_review_filter':"'all'::text",'p_has_people':'null::boolean',
          'p_has_vehicles':'null::boolean','p_min_confidence':'null::numeric','p_limit':'50','v_query':"'entrega'::text",'v_start':'null::time','v_end':'null::time','v_important':'false'}
        for key,value in literals.items():core=re.sub(r'\b'+key+r'\b',value,core)
        plan=c.execute('explain (analyze,buffers,format json) '+core).fetchone()[0]
        (out/f'{label}-{mode}-explain.json').write_text(json.dumps(plan,indent=2)+'\n')
        results[mode]['explainExecutionMs']=plan[0]['Execution Time']
        print(json.dumps({'phase':label+'-'+mode,**results[mode]}),flush=True)
    times=[]
    for _ in range(samples):
        start=time.perf_counter();search(c);search(c,{'p_embedding':vector()});times.append((time.perf_counter()-start)*1000)
    results['twoRpcWithoutProviderOrHttp']={'p50Ms':percentile(times,.5),'p95Ms':percentile(times,.95)}
    results['activeTenantVectors']=4009;results['dimensions']=768;results['ann']=False
    identity(c,'postgres')
    c.execute("delete from public.events where id::text like '20000000-%%'")
    c.execute('analyze')
    return results

def validate(c,socket,database):
    checks=[]
    identity(c,'postgres')
    assert c.execute('select enabled,backfill_enabled from private.assistant_embedding_control_v3').fetchone()==(False,False)
    for table in ['private.assistant_embedding_control_v3','private.assistant_embedding_jobs_v3']:
        for role in ['anon','authenticated']:
            assert c.execute("select has_table_privilege(%s,%s,'SELECT,INSERT,UPDATE,DELETE')",[role,table]).fetchone()[0] is False
        for privilege in ['SELECT','INSERT','UPDATE','DELETE']:
            assert c.execute("select has_table_privilege('service_role',%s,%s)",[table,privilege]).fetchone()[0] is True
    checks.append('new private tables reject anon/authenticated despite observed default ACLs; indexing/backfill controls OFF')
    for role,user,aal,client in [('anon',USER,'aal2',None),('service_role',USER,'aal2',None),('authenticated',OTHER_USER,'aal2',None),('authenticated',USER,'aal1',None),('authenticated',USER,'aal2','not-granted')]:assert_denied(c,role,user,aal,client)
    identity(c,'postgres')
    c.execute('insert into public.mcp_oauth_grants(user_id,client_id,organization_id) values(%s,%s,%s)',[USER,'synthetic-granted',ORG])
    identity(c,client='synthetic-granted');assert search(c)['returnedCount']>0
    identity(c);assert search(c)['returnedCount']>0;checks.append('RLS/MFA/membership/MCP/role execute isolation')
    identity(c,'postgres')
    assert c.execute("select has_function_privilege('authenticated','private.assistant_embedding_event_changed_v3()','EXECUTE')").fetchone()[0] is False
    # Assert only the four new RPCs, not historical v3 RPCs already in production.
    assert c.execute("select count(*)=4 and bool_and(not prosecdef) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('assistant_claim_embedding_jobs_v3','assistant_finish_embedding_job_v3','assistant_enqueue_embedding_backfill_v3','assistant_hybrid_event_search_v3')").fetchone()[0] is True
    identity(c)
    assert c.execute('select count(*) from public.event_embeddings').fetchone()[0]==9
    identity(c,aal='aal1');assert c.execute('select count(*) from public.event_embeddings').fetchone()[0]==0
    identity(c)
    matrix=json.loads((ROOT/'test/fixtures/assistant-hybrid-v3-matrix.json').read_text())
    for item in matrix:
        args=dict(item['args'])
        if item['axis'] is not None:args['p_embedding']=vector(item['axis'])
        found=search(c,args);assert sorted(e['id'] for e in found['events'])==sorted(uid(n) for n in item['expected']),item['question']
    checks.append(f'{len(matrix)} golden scoped questions with real canonical types')
    identity(c,'postgres');c.execute('begin');c.execute('delete from public.event_embeddings')
    identity(c);assert search(c)['embeddingCoverage']==0;assert search(c)['returnedCount']>0
    c.execute('rollback');checks.append('empty embeddings retain lexical retrieval; transaction rollback restores vectors')
    identity(c,'postgres');c.execute('begin')
    try:
        c.execute('update private.assistant_embedding_control_v3 set enabled=true,daily_token_limit=10000')
        old=c.execute('select assistant_embedding_hash from public.events where id=%s',[uid(12)]).fetchone()[0]
        c.execute('update public.events set tags=%s,analyzed_payload=%s where id=%s',[['package_handled'],'{}',uid(12)])
        new=c.execute('select assistant_embedding_hash,headline from public.events where id=%s',[uid(12)]).fetchone()
        assert old!=new[0] and 'pacote' in new[1]
        assert c.execute('select count(*) from public.event_embeddings where event_id=%s',[uid(12)]).fetchone()[0]==0
        assert c.execute('select source_hash from private.assistant_embedding_jobs_v3 where event_id=%s',[uid(12)]).fetchone()[0]==new[0]
        store(c,uid(12),vector())
        c.execute('update public.events set analyzed_payload=%s where id=%s',[json.dumps({'headline':'Pessoa com mochila'}),uid(12)])
        assert c.execute('select count(*) from public.event_embeddings where event_id=%s',[uid(12)]).fetchone()[0]==0
        c.execute('update public.events set deleted_at=now() where id=%s',[uid(12)])
        assert c.execute('select count(*) from private.assistant_embedding_jobs_v3 where event_id=%s',[uid(12)]).fetchone()[0]==0
        c.execute('update public.events set deleted_at=null where id=%s',[uid(12)])
        assert c.execute('select count(*) from private.assistant_embedding_jobs_v3 where event_id=%s',[uid(12)]).fetchone()[0]==1
        store(c,uid(12),vector())
        c.execute("update public.events set expires_at=now()-interval '1 second' where id=%s",[uid(12)])
        assert c.execute('select count(*) from public.event_embeddings where event_id=%s',[uid(12)]).fetchone()[0]==0
    finally:c.execute('rollback')
    checks.append('real BEFORE/AFTER triggers, generated hash, tags/payload, undelete and expiration atomicity')
    # Hard deletion cascades. A failed vector write never commits a cross-tenant row.
    c.execute('begin');c.execute('delete from public.events where id=%s',[uid(12)])
    assert c.execute('select count(*) from public.event_embeddings where event_id=%s',[uid(12)]).fetchone()[0]==0;c.execute('rollback')
    try:c.execute('update public.event_embeddings set organization_id=%s where event_id=%s',[OTHER_ORG,uid(1)])
    except psycopg.Error as e:assert 'embedding_source_invalid' in str(e)
    else:raise AssertionError('cross tenant write accepted')
    checks.append('hard delete FK cascade; cross-tenant write rejected')
    # Budget row deliberately serializes concurrent claims. Two native connections
    # must not claim the same lease, bypass reservations or create a lock cycle.
    c.execute('update private.assistant_embedding_control_v3 set enabled=true,daily_token_limit=10000')
    for n in [1,2,4,5]:c.execute('update public.events set analyzed_payload=%s where id=%s',[json.dumps({'headline':'Pessoa com capacete'}),uid(n)])
    def claim(_):
        with connect(socket,database) as worker:
            identity(worker,'service_role');return worker.execute('select public.assistant_claim_embedding_jobs_v3(2)').fetchone()[0]
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:jobs=sum(list(pool.map(claim,range(2))),[])
    assert len(jobs)==4 and len({job['eventId'] for job in jobs})==4
    reserved=c.execute('select reserved_tokens from private.assistant_embedding_control_v3').fetchone()[0]
    expected=c.execute("select sum(octet_length(assistant_embedding_text)) from public.events where id=any(%s::uuid[])",[[j['eventId'] for j in jobs]]).fetchone()[0]
    assert reserved==expected
    job=jobs[0]
    # Hold the event lock as a real updater; a completion waits and cannot insert
    # after the canonical headline trigger changes the hash in the committed row.
    c.execute('begin');c.execute('update public.events set analyzed_payload=%s where id=%s',[json.dumps({'headline':'Animal no portão'}),job['eventId']])
    def finish():
        with connect(socket,database) as worker:
            identity(worker,'service_role');worker.execute("set lock_timeout='2s'")
            return worker.execute('select public.assistant_finish_embedding_job_v3(%s,%s,%s,%s)',[job['eventId'],job['leaseToken'],job['sourceHash'],vector()]).fetchone()[0]
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(finish);time.sleep(.15)
        assert not pending.done();c.execute('commit');assert pending.result(timeout=3) is False
    checks.append('two worker connections: unique leases and exact shared reservation; updater/finish lock wait and stale CAS rejected')
    # Clock expiry is enforced even without an event UPDATE or retention worker.
    c.execute("update public.events set expires_at=clock_timestamp()+interval '250 milliseconds' where id=%s",[uid(12)])
    store(c,uid(12),vector(3));time.sleep(.3)
    identity(c)
    assert not any(e['id']==uid(12) for e in search(c,{'p_query':'animal','p_embedding':vector(3)})['events'])
    assert c.execute('select count(*) from public.event_embeddings where event_id=%s',[uid(12)]).fetchone()[0]==0
    identity(c,'postgres');assert c.execute('select count(*) from public.event_embeddings where event_id=%s',[uid(12)]).fetchone()[0]==1
    claim(0);assert c.execute('select count(*) from public.event_embeddings where event_id=%s',[uid(12)]).fetchone()[0]==0
    checks.append('clock expiry hidden by RLS/search before physical cleanup; claim purges expired vectors')
    # Third crashed lease is terminal; old events become invisible before purge.
    c.execute("update private.assistant_embedding_jobs_v3 set attempts=3,lease_expires_at=now()-interval '1 second' where status='processing'")
    claim(0)
    assert c.execute("select count(*) from private.assistant_embedding_jobs_v3 where status='processing' and attempts>=3").fetchone()[0]==0
    c.execute('update private.assistant_embedding_control_v3 set enabled=false')
    identity(c,'service_role');assert c.execute('select public.assistant_claim_embedding_jobs_v3(16)').fetchone()[0]==[]
    checks.append('exhausted lease terminal; worker returns empty with control OFF')
    identity(c,'postgres')
    assert c.execute('select deadlocks from pg_stat_database where datname=current_database()').fetchone()[0]==0
    return checks

def migration_locks_and_atomicity(socket,source):
    with connect(socket,'postgres') as admin:
        admin.execute('create database monitoria_lock_test template monitoria_schema')
        admin.execute('create database monitoria_rollback_test template monitoria_schema')
    with connect(socket,'monitoria_lock_test') as reader:
        reader.execute('begin');reader.execute('select 1 from public.events limit 1')
        def apply():
            with connect(socket,'monitoria_lock_test') as writer:
                writer.execute("set lock_timeout='2s'")
                started=time.perf_counter();writer.execute(source,prepare=False)
                return (time.perf_counter()-started)*1000
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            pending=pool.submit(apply);time.sleep(.15)
            locks=reader.execute("select mode from pg_locks where relation='public.events'::regclass and not granted").fetchall()
            assert ('AccessExclusiveLock',) in locks and not pending.done()
            reader.execute('commit');elapsed=pending.result(timeout=3)
    with connect(socket,'monitoria_rollback_test') as c:
        try:c.execute(source.replace('\ncommit;','\nselect 1/0;\ncommit;'),prepare=False)
        except psycopg.Error as e:assert e.sqlstate=='22012'
        else:raise AssertionError('injected migration failure did not fail')
        c.execute('rollback')
        assert c.execute("select to_regclass('private.assistant_embedding_jobs_v3')").fetchone()[0] is None
        assert c.execute("select count(*) from pg_attribute where attrelid='public.events'::regclass and attname='assistant_embedding_hash' and not attisdropped").fetchone()[0]==0
    return {'observedLock':'AccessExclusiveLock on events; deployment requires maintenance/lock budget',
      'readerBlockedApplyMs':elapsed,'rollbackAfterInjectedFailure':'all additive objects rolled back',
      'scope':'empty reconstructed schema; NOT a production DDL duration estimate'}

def main():
    if not __debug__:raise ValueError('validation requires Python assertions enabled')
    parser=argparse.ArgumentParser();parser.add_argument('--output',default='work/hybrid-native');parser.add_argument('--samples',type=int,default=40)
    parser.add_argument('--skip-baseline',action='store_true',help='only corrected measurement; no remote connection')
    parser.add_argument('--skip-benchmark',action='store_true',help='schema/lifecycle checks only; no timing claims')
    args=parser.parse_args()
    assert 20<=args.samples<=100
    out=(ROOT/args.output).resolve();out.mkdir(parents=True,exist_ok=True)
    socket=out/'socket';socket.mkdir(exist_ok=True)
    name=f'monitoria-v3-native-{os.getpid()}'
    report={'label':'Synthetic, native PG17; NOT production or real model relevance','image':IMAGE,'schema':None}
    try:
        docker('run','-d','--name',name,'--network','none','--mount',f'type=bind,src={socket},dst=/var/run/postgresql','-e','POSTGRES_HOST_AUTH_METHOD=trust',IMAGE)
        for _ in range(100):
            try:
                with connect(socket,'postgres') as c:
                    version,listening=c.execute("select version(),current_setting('listen_addresses')").fetchone()
                    if not listening:time.sleep(.2);continue # entrypoint's temporary init server
                    report['postgres']=version
                break
            except psycopg.OperationalError:time.sleep(.2)
        else:raise RuntimeError('isolated PostgreSQL unavailable')
        report['schema']=replay(socket)
        with connect(socket,'monitoria_schema') as c:report['pgvector']=c.execute("select extversion from pg_extension where extname='vector'").fetchone()[0]
        baseline=subprocess.run(['git','show',f'{BASE_SHA}:supabase/migrations/{MIGRATION.name}'],cwd=ROOT,check=True,capture_output=True,text=True).stdout
        current=MIGRATION.read_text()
        report['migration']=migration_locks_and_atomicity(socket,current)
        for label,source in [('baseline',baseline),('corrected',current)]:
            if label=='baseline' and args.skip_baseline:continue
            database='monitoria_'+label
            with connect(socket,'postgres') as c:c.execute(sql.SQL('create database {} template monitoria_schema').format(sql.Identifier(database)))
            with connect(socket,database) as c:
                c.execute('set search_path=public,extensions');c.execute(source,prepare=False);seed(c)
                if not args.skip_benchmark:report[label]=benchmark(c,source,out,label,args.samples)
                if label=='corrected':report['checks']=validate(c,socket,database)
        report['success']=True
    finally:
        (out/'report.json').write_text(json.dumps(report,indent=2)+'\n')
        docker('rm','-f','-v',name)
    print(json.dumps(report,indent=2))
if __name__=='__main__':main()

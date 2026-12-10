#!/usr/bin/env python3
"""Synthetic RTSP + real PG17.6 functions + PG bytea Storage emulator; no remote service."""
import argparse, json, os, pathlib, subprocess, time, uuid
ROOT=pathlib.Path(__file__).resolve().parents[3]
p=argparse.ArgumentParser();p.add_argument('--node',required=True);p.add_argument('--ffmpeg',required=True);p.add_argument('--ffprobe',required=True);p.add_argument('--lib',required=True);p.add_argument('--mediamtx',required=True);a=p.parse_args()
name='pdv-rtsp-e2e-'+uuid.uuid4().hex[:12]
docker_env={k:v for k,v in os.environ.items() if k not in ('DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH')}
def cmd(*args,**kw):
 if args and args[0]=='docker':args=('docker','--host=unix:///var/run/docker.sock',*args[1:]);kw.setdefault('env',docker_env)
 return subprocess.run(args,check=True,**kw)
def sql(s):return cmd('docker','exec','-i',name,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres',input=s,text=True,stdout=subprocess.PIPE)
image=json.loads(subprocess.check_output(['docker','--host=unix:///var/run/docker.sock','image','inspect','postgres:17.6-alpine'],text=True,env=docker_env))[0]['Id']
try:
 cmd('docker','run','--pull=never','--detach','--name',name,'--label','monitoria.synthetic=pdv-rtsp','--network','none','--memory=1g','--cpus=2','--pids-limit=256','--tmpfs','/var/lib/postgresql/data:rw,size=512m','--env','POSTGRES_HOST_AUTH_METHOD=trust',image,stdout=subprocess.DEVNULL)
 for _ in range(60):
  ready=subprocess.run(['docker','--host=unix:///var/run/docker.sock','exec',name,'sh','-c','test "$(cat /proc/1/comm)" = postgres && pg_isready -U postgres'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env=docker_env)
  if ready.returncode==0:break
  time.sleep(.25)
 else:raise RuntimeError('PG did not start')
 if not sql('show server_version').stdout.strip().startswith('17.6'):raise RuntimeError('Wrong PG version')
 sql('''create role anon;create role authenticated;create role service_role bypassrls;
 create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(bucket_id text);alter table storage.objects enable row level security;
 create table public.organizations(id uuid primary key);create table public.cameras(id uuid primary key,organization_id uuid references organizations(id));
 create table public.pdv_legal_camera_bindings(organization_id uuid,camera_id uuid,zone_id uuid,branch_code text,terminal_id text,status text);
 create table public.test_frame_objects(path text primary key,bytes bytea not null);
 grant select on public.cameras,public.pdv_legal_camera_bindings to service_role;
 insert into public.organizations values('00000000-0000-4000-8000-000000000001');
 insert into public.cameras values('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001');
 insert into public.pdv_legal_camera_bindings values
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','37766','FC77706E2048','draft'),
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000004','37766','8CFE728B0857','draft');''')
 sql((ROOT/'supabase/migrations/20261016020000_pdv_legal_minimal_storage_off.sql').read_text())
 sql((ROOT/'supabase/migrations/20261016050000_pdv_legal_atomic_batch_off.sql').read_text())
 sql((ROOT/'supabase/migrations/20261028134816_pdv_temporal_sessions_off.sql').read_text())
 sql("insert into public.pdv_temporal_gates values('00000000-0000-4000-8000-000000000001',true);")
 env={**os.environ,'PDV_RTSP_TEST_CONTAINER':name,'MONITORIA_FFMPEG_PATH':a.ffmpeg,'MONITORIA_FFPROBE_PATH':a.ffprobe,'MONITORIA_SYNTHETIC_RTSP_SERVER':a.mediamtx,'LD_LIBRARY_PATH':a.lib}
 cmd(a.node,'--import','tsx','--test','test/agent-pdv-linux-dual-rtsp.test.ts',cwd=ROOT,env=env)
 print('Isolated native PostgreSQL17.6 and bytea Storage emulator; Auth/HTTP and real Supabase Storage not tested.')
finally:subprocess.run(['docker','--host=unix:///var/run/docker.sock','rm','--force',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env=docker_env)

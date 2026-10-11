import os,json,secrets,time,importlib.util,base64,hmac,hashlib
from pathlib import Path
import psycopg
ROOT=Path(__file__).resolve().parents[3]; OUT=ROOT/'work/real-smoke';OUT.mkdir(exist_ok=True)
spec=importlib.util.spec_from_file_location('reconcile',ROOT/'scripts/reconcile-assistant-hybrid-v3-schema.py');r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r);d=r.native.docker
password=secrets.token_hex(20);secret=secrets.token_hex(32)
def jwt(role):
 enc=lambda x:base64.urlsafe_b64encode(json.dumps(x,separators=(',',':')).encode()).rstrip(b'=')
 body=enc({'alg':'HS256','typ':'JWT'})+b'.'+enc({'role':role,'iss':'supabase','iat':int(time.time()),'exp':int(time.time())+86400})
 return (body+b'.'+base64.urlsafe_b64encode(hmac.new(secret.encode(),body,hashlib.sha256).digest()).rstrip(b'=')).decode()
keys={'anon':jwt('anon'),'service':jwt('service_role'),'secret':secret,'password':password}
(OUT/'keys.json').write_text(json.dumps(keys));os.chmod(OUT/'keys.json',0o600)
socket=OUT/'socket';socket.mkdir(exist_ok=True)
name='monitoria-real-smoke'
d('network','create','--internal',name)
d('run','-d','--name',name+'-db','--network',name,'--network-alias','db','--mount',f'type=bind,src={socket},dst=/var/run/postgresql','-e','POSTGRES_HOST_AUTH_METHOD=trust','-e','POSTGRES_USER=monitoria_test_admin',r.native.IMAGE)
for _ in range(200):
 if 'PostgreSQL init process complete' not in d('logs',name+'-db').stdout:
  time.sleep(.2);continue
 try:
  c=psycopg.connect(host=str(socket),dbname='postgres',user='monitoria_test_admin',autocommit=True);break
 except psycopg.OperationalError:time.sleep(.2)
else:raise RuntimeError('local_pg_unavailable')
c.execute('create role postgres login superuser createdb createrole; alter database postgres owner to postgres;')
for role,attrs in [('anon',''),('authenticated',''),('service_role','bypassrls'),('supabase_auth_admin','login'),('supabase_storage_admin','login bypassrls'),('authenticator','login noinherit')]:
 c.execute(f'create role {role} {attrs}');
 if 'login' in attrs:c.execute(f"alter role {role} password '{password}'")
c.execute('grant anon,authenticated,service_role to authenticator; grant anon,authenticated,service_role to supabase_storage_admin;create schema auth authorization supabase_auth_admin;create schema storage authorization supabase_storage_admin;create schema extensions;create extension vector with schema extensions;create extension pgcrypto with schema extensions; grant usage on schema public,auth,storage,extensions to anon,authenticated,service_role,supabase_auth_admin,supabase_storage_admin; grant create on schema public to supabase_storage_admin;')
c.execute("create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}')$$;create function auth.uid() returns uuid language sql stable as $$select nullif(auth.jwt()->>'sub','')::uuid$$;create function auth.role() returns text language sql stable as $$select auth.jwt()->>'role'$$;")
c.execute('alter role supabase_auth_admin set search_path=auth; alter function auth.uid() owner to supabase_auth_admin; alter function auth.jwt() owner to supabase_auth_admin; alter function auth.role() owner to supabase_auth_admin;')
def run(service,image,env,port):
 env.update(HTTP_PROXY='',HTTPS_PROXY='',ALL_PROXY='',NO_PROXY='*')
 file=OUT/(service+'.env');file.write_text('\n'.join(k+'='+str(v) for k,v in env.items())+'\n');os.chmod(file,0o600)
 return d('run','-d','--name',name+'-'+service,'--network',name,'--network-alias',service,'-p',f'127.0.0.1:{port[0]}:{port[1]}','--env-file',str(file),image)
run('auth','supabase/gotrue@sha256:c0c25187a6b835e65a6f6e6c6b39d090e832d40e6de5186f2c038e0411944232',dict(GOTRUE_API_HOST='0.0.0.0',GOTRUE_API_PORT=9999,API_EXTERNAL_URL='http://127.0.0.1:54321',GOTRUE_DB_DRIVER='postgres',GOTRUE_DB_DATABASE_URL=f'postgres://supabase_auth_admin:{password}@db:5432/postgres',GOTRUE_SITE_URL='http://127.0.0.1:3000',GOTRUE_URI_ALLOW_LIST='http://127.0.0.1:3001',GOTRUE_JWT_ADMIN_ROLES='service_role',GOTRUE_JWT_AUD='authenticated',GOTRUE_JWT_DEFAULT_GROUP_NAME='authenticated',GOTRUE_JWT_SECRET=secret,GOTRUE_JWT_EXP=120,GOTRUE_EXTERNAL_EMAIL_ENABLED='true',GOTRUE_MAILER_AUTOCONFIRM='true',GOTRUE_EXTERNAL_PHONE_ENABLED='false',GOTRUE_MFA_TOTP_ENROLL_ENABLED='true',GOTRUE_MFA_TOTP_VERIFY_ENABLED='true',GOTRUE_RATE_LIMIT_TOKEN_REFRESH=1000,GOTRUE_RATE_LIMIT_SIGN_IN_SIGN_UP=1000), (54322,9999))
run('rest','postgrest/postgrest:v13.0.7',dict(PGRST_DB_URI=f'postgres://authenticator:{password}@db:5432/postgres',PGRST_DB_SCHEMAS='public',PGRST_DB_EXTRA_SEARCH_PATH='public,extensions',PGRST_DB_ANON_ROLE='anon',PGRST_JWT_SECRET=secret,PGRST_SERVER_PORT=3000), (54323,3000))
run('storage','supabase/storage-api@sha256:f1546fac6d1c7e345428ac904bfaa7be7cecd50a1f549fe1cf38c628a7b15c85',dict(ANON_KEY=keys['anon'],SERVICE_KEY=keys['service'],POSTGREST_URL='http://rest:3000',AUTH_JWT_SECRET=secret,DATABASE_URL=f'postgres://supabase_storage_admin:{password}@db:5432/postgres',STORAGE_PUBLIC_URL='http://127.0.0.1:54321',REQUEST_ALLOW_X_FORWARDED_PATH='true',FILE_SIZE_LIMIT=5242880,STORAGE_BACKEND='file',FILE_STORAGE_BACKEND_PATH='/tmp/storage',TENANT_ID='synthetic',REGION='local',GLOBAL_S3_BUCKET='synthetic',ENABLE_IMAGE_TRANSFORMATION='false'), (54324,5000))
print('Local real Auth/PostgREST/Storage started; credentials only in mode600 scratch files.')

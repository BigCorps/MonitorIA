import importlib.util,json
from pathlib import Path
import psycopg
root=Path(__file__).resolve().parents[3];spec=importlib.util.spec_from_file_location('rec',root/'scripts/reconcile-assistant-hybrid-v3-schema.py');r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
# Real platform schemas are already owned and migrated by Auth and Storage.
# No stubs or replacement of their dependency tables.
r.native.BOOTSTRAP='create publication supabase_realtime;'
load=lambda n:json.loads((Path(__import__('os').environ['MONITORIA_LOCAL_CATALOG'])/n).read_text())
with psycopg.connect(host=str(root/'work/real-smoke/socket'),dbname='postgres',user='postgres',autocommit=True) as c:
 r.restore(c,load('remote-catalog.json'),load('remote-functions.json'),load('remote-sequences.json'),load('remote-platform.json'),load('remote-history.json'))
 r.restore_roles(c,load('remote-role-metadata.json'))
 c.execute('reset role')
 # Hosted Supabase explicitly authorizes postgres policy DDL via supautils.policy_grants.
 # Plain PG17 lacks that extension. LOCAL-ONLY temporary owner membership emulates
 # policy creation power, then is revoked; authenticated/anon grants stay unchanged.
 with psycopg.connect(host=str(root/'work/real-smoke/socket'),dbname='postgres',user='monitoria_test_admin',autocommit=True) as ddl:
  ddl.execute('grant supabase_storage_admin to postgres with inherit true,set true')
 # Preserve the two inspected Storage SELECT policies; never invent a permissive policy.
 for policy in load('observed-storage-policies.json'):
  assert policy['cmd']=='SELECT' and policy['tablename']=='objects'
  roles=policy['roles'].strip('{}').split(',')
  from psycopg import sql
  definition=sql.SQL('create policy {} on storage.objects as permissive for select to {} using (').format(sql.Identifier(policy['policyname']),sql.SQL(',').join(map(sql.Identifier,roles))).as_string()+policy['qual']+')'
  c.execute(definition,prepare=False)
 c.execute('grant select on storage.objects to authenticated; grant usage on schema storage to authenticated;')
 prepare_spec=importlib.util.spec_from_file_location('prepare',root/'scripts/prepare-assistant-search-v3-activation.py')
 prepare=importlib.util.module_from_spec(prepare_spec);prepare_spec.loader.exec_module(prepare)
 prepare.prepare(root/'work/real-smoke/activation-review')
 c.execute((root/'work/real-smoke/activation-review/apply-reviewed.sql').read_text(),prepare=False)
 assert c.execute('select count(*) from supabase_migrations.schema_migrations').fetchone()[0]==156
 with psycopg.connect(host=str(root/'work/real-smoke/socket'),dbname='postgres',user='monitoria_test_admin',autocommit=True) as ddl:
  ddl.execute('revoke supabase_storage_admin from postgres')
print('Observed public/private restored over REAL platform tables; reviewed atomic bundle applied LOCAL ONLY, flags OFF.')

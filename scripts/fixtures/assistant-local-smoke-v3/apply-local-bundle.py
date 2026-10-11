# Only this disposable local socket; never accepts a remote DSN.
import importlib.util
from pathlib import Path
import psycopg
root=Path(__file__).resolve().parents[3];out=root/'work/real-smoke'
with psycopg.connect(host=str(out/'socket'),dbname='postgres',user='monitoria_test_admin',autocommit=True) as ddl:
 ddl.execute('grant supabase_storage_admin to postgres with inherit true,set true')
 try:
  with psycopg.connect(host=str(out/'socket'),dbname='postgres',user='postgres',autocommit=True) as c:
   assert c.execute('select count(*) from supabase_migrations.schema_migrations').fetchone()[0]==153
   spec=importlib.util.spec_from_file_location('prepare',root/'scripts/prepare-assistant-search-v3-activation.py');prepare=importlib.util.module_from_spec(spec);spec.loader.exec_module(prepare)
   prepare.prepare(out/'activation-review')
   c.execute((out/'activation-review/apply-reviewed.sql').read_text(),prepare=False)
   assert c.execute('select count(*) from supabase_migrations.schema_migrations').fetchone()[0]==156
   assert c.execute('select enabled,backfill_enabled,automatic_enrollment from private.assistant_embedding_control_v3').fetchone()==(False,False,False)
   c.execute("notify pgrst,'reload schema'")
 finally:ddl.execute('revoke supabase_storage_admin from postgres')
print('Reviewed bundle installed only in disposable local runtime; history156, controls OFF.')

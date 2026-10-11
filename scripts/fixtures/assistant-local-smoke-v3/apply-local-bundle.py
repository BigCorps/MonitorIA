# Only this disposable local socket; never accepts a remote DSN.
import importlib.util,json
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
   bundle=(out/'activation-review/apply-reviewed.sql').read_text()
   checks=[]
   def rolled_back():
    assert c.execute('select count(*) from supabase_migrations.schema_migrations').fetchone()[0]==153
    assert c.execute("select to_regclass('private.assistant_embedding_control_v3') is null").fetchone()[0]
   # A simultaneous migration writer must block BEFORE the history guard or DDL.
   with psycopg.connect(host=str(out/'socket'),dbname='postgres',user='monitoria_test_admin') as writer:
    writer.execute('lock table supabase_migrations.schema_migrations in row exclusive mode')
    try:c.execute(bundle,prepare=False)
    except psycopg.errors.LockNotAvailable:c.execute('rollback');checks.append('history_writer_lock_timeout')
    else:raise AssertionError('concurrent_history_writer_not_blocked')
   rolled_back()
   # A corrupt canonical record is rejected before COMMIT; all DDL rolls back.
   tampered=bundle.replace('do $reviewed_sources$begin',"update supabase_migrations.schema_migrations set name='injected' where version='20261010220258';\ndo $reviewed_sources$begin",1)
   try:c.execute(tampered,prepare=False)
   except psycopg.errors.RaiseException as error:
    assert 'migration_source_mismatch_20261010220258' in str(error)
    c.execute('rollback');checks.append('canonical_source_mismatch_rollback')
   else:raise AssertionError('canonical_record_tampering_not_rejected')
   rolled_back()
   failing=bundle.rsplit('commit;',1)[0]+"do $$begin raise exception 'injected_late_failure'; end;$$; commit;"
   try:c.execute(failing,prepare=False)
   except psycopg.errors.RaiseException:c.execute('rollback');checks.append('late_failure_complete_rollback')
   else:raise AssertionError('late_failure_not_rejected')
   rolled_back()
   c.execute(bundle,prepare=False)
   checks.append('atomic_153_to_156_off')
   (out/'atomic-bundle-report.json').write_text(json.dumps({'localOnly':True,'checks':checks},indent=2)+'\n')
   assert c.execute('select count(*) from supabase_migrations.schema_migrations').fetchone()[0]==156
   assert c.execute('select enabled,backfill_enabled,automatic_enrollment from private.assistant_embedding_control_v3').fetchone()==(False,False,False)
   c.execute("notify pgrst,'reload schema'")
 finally:ddl.execute('revoke supabase_storage_admin from postgres')
print('Reviewed bundle installed only in disposable local runtime; history156, controls OFF.')

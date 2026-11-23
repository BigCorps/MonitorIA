#!/usr/bin/env python3
"""Runs approved migration bytes on an isolated PostgreSQL17.6 container; never accepts a remote DB URL."""
import concurrent.futures, pathlib, subprocess, time, uuid, unittest
ROOT=pathlib.Path(__file__).resolve().parents[2]
NAME='monitoria-android-test-'+uuid.uuid4().hex[:10]
MIGRATION=next((ROOT/'supabase/migrations').glob('*_android_private_agent_authorization_off.sql'))
CODE3_COMPAT=ROOT/'supabase/migrations/20261119170100_android_sk210_code3_pairing_compat.sql'
CODE4_COMPAT=ROOT/'supabase/migrations/20261119194000_android_sk210_code4_pairing_compat.sql'
CODE5_COMPAT=ROOT/'supabase/migrations/20261119211500_android_local_discovery_code5_pairing.sql'
CODE6_COMPAT=ROOT/'supabase/migrations/20261119230000_android_sk210_local_preview_code6_pairing.sql'
CODE7_COMPAT=ROOT/'supabase/migrations/20261119234500_android_sk210_onvif_rtmp_code7_pairing.sql'
CODE8_COMPAT=ROOT/'supabase/migrations/20261120003000_android_sk210_rtmp_diagnostics_code8_pairing.sql'
CODE9_COMPAT=ROOT/'supabase/migrations/20261120013000_android_agent_rtmp_code9_pairing.sql'
CODE10_COMPAT=ROOT/'supabase/migrations/20261120014500_android_agent_binding_code10_pairing.sql'
CODE11_COMPAT=ROOT/'supabase/migrations/20261120020000_android_rtmp_persistent_code11_pairing.sql'
CODE12_COMPAT=ROOT/'supabase/migrations/20261120142000_android_capture_stability_code12_pairing.sql'
CODE13_COMPAT=ROOT/'supabase/migrations/20261120152500_android_h264_copy_code13_pairing.sql'
def docker(*args,stdin=None,check=True):
    result=subprocess.run(['docker','--host=unix:///var/run/docker.sock',*args],input=stdin,text=True,capture_output=True)
    if check and result.returncode: raise RuntimeError(result.stderr)
    return result
def sql(text,check=True): return docker('exec','-i',NAME,'psql','-h','127.0.0.1','-U','postgres','-v','ON_ERROR_STOP=1','-At',stdin=text,check=check)
def pair(code='synthetic',token='token-hash',key='a'*64,version='0.2.11-private'):
    return f"SET ROLE service_role;SELECT * FROM public.pair_android_private_agent('{code}','{token}','{key}','-----BEGIN PUBLIC KEY-----'+repeat('A',60)+'-----END PUBLIC KEY-----','armeabi-v7a','{version}');".replace("'-----BEGIN PUBLIC KEY-----'+repeat('A',60)+'-----END PUBLIC KEY-----'","'-----BEGIN PUBLIC KEY-----'||repeat('A',60)||'-----END PUBLIC KEY-----'")
def seed(enabled=True):
    sql("TRUNCATE agent_pairing_codes,agent_installation_keys,agent_installation_nonces,agent_installation_enrollment_grants,agent_installation_recovery_grants,agent_cameras,agents,android_agent_project_authorizations CASCADE;")
    sql(f"INSERT INTO android_agent_project_authorizations(organization_id,site_id,enabled,expires_at,camera_ids) VALUES('11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333',{'true' if enabled else 'false'},now()+interval '1 day',ARRAY['55555555-5555-4555-8555-555555555555']::uuid[]);INSERT INTO agent_pairing_codes(organization_id,site_id,camera_id,code_hash,expires_at) VALUES('11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333','55555555-5555-4555-8555-555555555555','synthetic',now()+interval '15 minutes');")
class AndroidDatabase(unittest.TestCase):
    def setUp(self): seed()
    def test_version(self):self.assertTrue(sql('SHOW server_version;').stdout.startswith('17.6'))
    def test_atomic_pair_and_key(self):
        sql(pair());self.assertEqual(sql("SELECT count(*) FROM agent_installation_keys WHERE installation_platform='android';").stdout.strip(),'1')
    def test_code12_remains_allowed_after_code13_upgrade(self):
        sql(pair(version='0.2.10-private'))
        self.assertEqual(sql("SELECT version FROM agents WHERE platform='android';").stdout.strip(),'0.2.10-private')
    def test_code11_remains_allowed_after_code12_upgrade(self):
        sql(pair(version='0.2.9-private'))
        self.assertEqual(sql("SELECT version FROM agents WHERE platform='android';").stdout.strip(),'0.2.9-private')
    def test_code10_remains_allowed_after_code11_upgrade(self):
        sql(pair(version='0.2.8-private'))
        self.assertEqual(sql("SELECT version FROM agents WHERE platform='android';").stdout.strip(),'0.2.8-private')
    def test_code9_remains_allowed_after_code10_upgrade(self):
        sql(pair(version='0.2.7-private'))
        self.assertEqual(sql("SELECT version FROM agents WHERE platform='android';").stdout.strip(),'0.2.7-private')
    def test_code8_remains_allowed_after_code9_upgrade(self):
        sql(pair(version='0.2.6-private'))
        self.assertEqual(sql("SELECT version FROM agents WHERE platform='android';").stdout.strip(),'0.2.6-private')
    def test_code7_remains_allowed_after_code8_upgrade(self):
        sql(pair(version='0.2.5-private'))
        self.assertEqual(sql("SELECT version FROM agents WHERE platform='android';").stdout.strip(),'0.2.5-private')
    def test_code6_remains_allowed_after_code7_upgrade(self):
        sql(pair(version='0.2.4-private'))
        self.assertEqual(sql("SELECT version FROM agents WHERE platform='android';").stdout.strip(),'0.2.4-private')
    def test_code5_remains_allowed_after_code6_upgrade(self):
        sql(pair(version='0.2.3-private'))
        self.assertEqual(sql("SELECT version FROM agents WHERE platform='android';").stdout.strip(),'0.2.3-private')
    def test_code3_upgrader_identity_still_allowed(self):
        sql(pair(version='0.2.1-private'))
        self.assertEqual(sql("SELECT version FROM agents WHERE platform='android';").stdout.strip(),'0.2.1-private')
    def test_old_private_version_rejected_without_consuming_code(self):
        self.assertNotEqual(sql(pair(version='0.1.0-private'),False).returncode,0)
        self.assertEqual(sql("SELECT count(*) FROM agent_pairing_codes WHERE used_at IS NOT NULL;").stdout.strip(),'0')
        # Existing code2 remains supported, but code1 is rejected.
        sql(pair(version='0.2.0-private'))
        self.assertEqual(sql("SELECT version FROM agents WHERE platform='android';").stdout.strip(),'0.2.0-private')
    def test_off_does_not_consume_code(self):
        sql('UPDATE android_agent_project_authorizations SET enabled=false;');self.assertNotEqual(sql(pair(),False).returncode,0);self.assertEqual(sql('SELECT count(*) FROM agent_pairing_codes WHERE used_at IS NOT NULL;').stdout.strip(),'0')
    def test_project_expired(self):
        sql("UPDATE android_agent_project_authorizations SET created_at=now()-interval '2 days',expires_at=now()-interval '1 day';");self.assertNotEqual(sql(pair(),False).returncode,0)
    def test_cross_tenant_camera(self):
        sql("UPDATE android_agent_project_authorizations SET camera_ids=ARRAY['66666666-6666-4666-8666-666666666666']::uuid[];");self.assertNotEqual(sql(pair(),False).returncode,0)
    def test_cross_tenant_site(self):
        sql("UPDATE android_agent_project_authorizations SET organization_id='22222222-2222-4222-8222-222222222222';");self.assertNotEqual(sql(pair(),False).returncode,0)
    def test_second_camera_requires_physical_validation(self):
        self.assertNotEqual(sql('UPDATE android_agent_project_authorizations SET maximum_cameras=2;',False).returncode,0)
    def test_public_cannot_authorize(self):
        self.assertNotEqual(sql('SET ROLE authenticated;UPDATE android_agent_project_authorizations SET enabled=true;',False).returncode,0)
        self.assertNotEqual(sql('SET ROLE anon;SELECT * FROM android_agent_project_authorizations;',False).returncode,0)
        self.assertNotEqual(sql('SET ROLE authenticated;'+pair().split('SET ROLE service_role;')[1],False).returncode,0)
    def test_lost_response_same_identity_is_idempotent(self):
        first=sql(pair()).stdout;self.assertEqual(first,sql(pair()).stdout);self.assertEqual(sql('SELECT count(*) FROM agents;').stdout.strip(),'1')
    def test_used_pair_cannot_replace_key(self):
        sql(pair());self.assertNotEqual(sql(pair(key='b'*64),False).returncode,0)
    def test_disabled_agent_cannot_be_reactivated(self):
        sql(pair());sql("UPDATE agents SET status='disabled';");self.assertNotEqual(sql(pair(),False).returncode,0)
    def test_platform_binding_immutable(self):
        sql(pair());self.assertNotEqual(sql("UPDATE agent_installation_keys SET installation_platform='desktop',android_authorization_id=NULL;",False).returncode,0)
    def test_no_silent_desktop_replacement(self):
        desktop_id='99999999-9999-4999-8999-999999999999'
        sql("INSERT INTO agents(id,organization_id,site_id,status,platform) VALUES('"+desktop_id+"','11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333','online','win32');")
        sql("INSERT INTO agent_cameras(agent_id,camera_id,enabled) VALUES('"+desktop_id+"','55555555-5555-4555-8555-555555555555',true);")
        self.assertNotEqual(sql(pair(),False).returncode,0)
        self.assertEqual(sql("SELECT count(*) FROM agents WHERE id='"+desktop_id+"' AND status='online';").stdout.strip(),'1')
        self.assertEqual(sql("SELECT count(*) FROM agent_cameras WHERE agent_id='"+desktop_id+"' AND enabled;").stdout.strip(),'1')
        self.assertEqual(sql("SELECT count(*) FROM agent_pairing_codes WHERE used_at IS NOT NULL;").stdout.strip(),'0')
    def test_expired_pair(self):
        sql("UPDATE agent_pairing_codes SET expires_at=now()-interval '1 second';");self.assertNotEqual(sql(pair(),False).returncode,0)
    def test_rollback_on_duplicate_key(self):
        sql("INSERT INTO agents(id,status) VALUES('77777777-7777-4777-8777-777777777777','disabled');INSERT INTO agent_installation_keys(agent_id,key_id,public_key_pem) VALUES('77777777-7777-4777-8777-777777777777',repeat('a',64),'-----BEGIN PUBLIC KEY-----'||repeat('A',60)||'-----END PUBLIC KEY-----');")
        self.assertNotEqual(sql(pair(),False).returncode,0);self.assertEqual(sql('SELECT count(*) FROM agent_pairing_codes WHERE used_at IS NOT NULL;').stdout.strip(),'0')
    def test_concurrent_one_time_pair(self):
        with concurrent.futures.ThreadPoolExecutor(2) as pool:results=list(pool.map(lambda _:sql(pair(),False),range(2)))
        self.assertTrue(all(r.returncode==0 for r in results));self.assertEqual(sql('SELECT count(*) FROM agents;').stdout.strip(),'1')
    def test_concurrent_legacy_same_code_does_not_deadlock(self):
        legacy="BEGIN;SET application_name='synthetic-legacy-pair';SELECT id FROM agent_pairing_codes WHERE code_hash='synthetic' FOR UPDATE;SELECT pg_sleep(1);SELECT * FROM consume_agent_pairing_code('synthetic','Synthetic desktop','desktop-token','win32','x64','1.0.4','{}');COMMIT;"
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            future=pool.submit(sql,legacy,False)
            for _ in range(50):
                if sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='synthetic-legacy-pair' AND wait_event='PgSleep';").stdout.strip()=='1':break
                time.sleep(.02)
            android=sql(pair(),False);desktop=future.result()
        self.assertEqual(desktop.returncode,0,desktop.stderr);self.assertNotEqual(android.returncode,0)
        self.assertNotIn('deadlock',android.stderr.lower());self.assertEqual(sql("SELECT count(*) FROM agents WHERE status<>'disabled';").stdout.strip(),'1')
    def test_table_lock_timeout_is_runtime_not_only_migration(self):
        lock="BEGIN;LOCK TABLE agents IN SHARE ROW EXCLUSIVE MODE;SET application_name='synthetic-lock-holder';SELECT pg_sleep(4);ROLLBACK;"
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            future=pool.submit(sql,lock)
            for _ in range(50):
                if sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='synthetic-lock-holder' AND wait_event='PgSleep';").stdout.strip()=='1':break
                time.sleep(.02)
            started=time.monotonic();result=sql(pair(),False);duration=time.monotonic()-started
            future.result()
        self.assertNotEqual(result.returncode,0);self.assertIn('lock timeout',result.stderr);self.assertLess(duration,3.8)
        self.assertEqual(sql('SELECT count(*) FROM agent_pairing_codes WHERE used_at IS NOT NULL;').stdout.strip(),'0')
    def test_android_marker_never_downgrades(self):
        sql(pair());self.assertNotEqual(sql('UPDATE agents SET android_private=false;',False).returncode,0)
    def test_nonce_replay(self):
        sql(pair());sql("INSERT INTO agent_installation_nonces SELECT id,repeat('a',32),1700000000000,now() FROM agents;")
        self.assertNotEqual(sql("INSERT INTO agent_installation_nonces SELECT id,repeat('a',32),1700000000000,now() FROM agents;",False).returncode,0)
    def test_reapply_preserves_data(self):
        sql(pair());sql(MIGRATION.read_text());sql(CODE3_COMPAT.read_text());sql(CODE4_COMPAT.read_text());sql(CODE5_COMPAT.read_text());sql(CODE6_COMPAT.read_text());sql(CODE7_COMPAT.read_text());sql(CODE8_COMPAT.read_text());sql(CODE9_COMPAT.read_text());sql(CODE10_COMPAT.read_text());sql(CODE11_COMPAT.read_text());sql(CODE12_COMPAT.read_text());sql(CODE13_COMPAT.read_text());self.assertEqual(sql('SELECT count(*) FROM agent_installation_keys;').stdout.strip(),'1')
if __name__=='__main__':
    docker('run','--rm','-d','--name',NAME,'--network','none','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:17.6-alpine')
    try:
        for _ in range(30):
            if docker('exec',NAME,'pg_isready','-h','127.0.0.1','-U','postgres',check=False).returncode==0:break
            time.sleep(.3)
        sql((ROOT/'android-agent/tools/postgres-fixture.sql').read_text())
        sql((ROOT/'supabase/migrations/20260828195500_repair_pairing_preserves_cameras.sql').read_text())
        sql((ROOT/'supabase/migrations/20261018152120_agent_v104_installation_proof.sql').read_text())
        sql(MIGRATION.read_text());sql(CODE3_COMPAT.read_text());sql(CODE4_COMPAT.read_text());sql(CODE5_COMPAT.read_text());sql(CODE6_COMPAT.read_text());sql(CODE7_COMPAT.read_text());sql(CODE8_COMPAT.read_text());sql(CODE9_COMPAT.read_text());sql(CODE10_COMPAT.read_text());sql(CODE11_COMPAT.read_text());sql(CODE12_COMPAT.read_text());sql(CODE13_COMPAT.read_text());unittest.main(verbosity=2)
    finally:docker('stop',NAME,check=False)

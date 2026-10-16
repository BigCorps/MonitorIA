"""Reassessment at 525416e: exact complete migration, no syntax patch.
Hardcoded isolated Docker container only; never a remote DSN.
Functional security regressions against the complete pending migration.
"""
import concurrent.futures, json, subprocess, unittest
C='monitoria-pr33-reaudit-pg17'
def uid(n,group=1): return f'{group}0000000-0000-4000-8000-{n:012d}'
OA,OB=uid(1,2),uid(2,2)
UA,UB,VIEW,OUT,DUAL=[uid(i) for i in range(1,6)]
CA,CB,CA2=[uid(i,3) for i in range(1,4)]
RA,RB,RDEL,RCAM=[uid(i,4) for i in range(1,5)]
SA,SB,SW=[uid(i,5) for i in range(1,4)]
CR,RELEASED,CRB=[uid(i,6) for i in range(1,4)]
D1=uid(1,7)
def adapt_fixture_inserts(q):
    # Explicit synthetic seed adaptation to the real schema's required columns.
    import re
    q=re.sub(r'insert into organization_members values', 'insert into organization_members(organization_id,user_id,role) values',q,flags=re.I)
    def credits(m):
      return "insert into assistant_usage_events(id,organization_id,status,request_key,allowance_id,consumption_source,reserved_at,reservation_expires_at) select v.id::uuid,v.org::uuid,v.status,v.key,case when v.org='"+OA+"' then 'e0000000-0000-4000-8000-000000000001'::uuid else 'e0000000-0000-4000-8000-000000000002'::uuid end,'manual',now(),now()+interval '10 minutes' from (values "+m[1]+") v(id,org,status,key)"
    q=re.sub(r'insert into assistant_usage_events values\s*(\([^;]+\))',credits,q,flags=re.I)
    def alerts(m):
      return "insert into intelligent_alerts(id,organization_id,alert_code,camera_id,severity,title,summary,confidence,reason,recommendation,source_entity_type,source_entity_id,observed_at,dedupe_key) select v.id::uuid,v.org::uuid,v.code,v.camera::uuid,'info','LOCAL alert','LOCAL summary',0.5,'LOCAL reason','LOCAL recommendation','camera',v.id::uuid,now(),v.id from (values "+m[1]+") v(id,org,code,camera)"
    return re.sub(r'insert into intelligent_alerts values\s*(\([^;]+\))',alerts,q,flags=re.I)
def sql(q,user=None,aal='aal2',role='authenticated'):
    q=adapt_fixture_inserts(q)
    prefix='\\set VERBOSITY verbose\nset statement_timeout=\'10s\'; set lock_timeout=\'5s\';\n'
    if user: prefix+=f"set role {role}; set request.jwt.claims='{json.dumps({'sub':user,'aal':aal})}';\n"
    return subprocess.run(['docker','exec','-i',C,'psql','-X','-qAt','-U','postgres','-v','ON_ERROR_STOP=1'],input=prefix+q,text=True,capture_output=True)
def ok(q,**kw):
    p=sql(q,**kw)
    if p.returncode: raise AssertionError(p.stderr)
    return p.stdout.strip()
def deny(q,code='42501',**kw):
    p=sql(q,**kw)
    if p.returncode==0 or code not in p.stderr: raise AssertionError(f'Expected {code}, got {p.returncode}: {p.stderr} {p.stdout}')
    return p.stderr

def rule(rid,org,creator,camera,channel='sms'):
    cam=f"'{camera}'" if camera else 'null'
    return f"insert into aviso_rules(id,organization_id,created_by,name,source_kind,alert_code,camera_id,camera_scope,channel) values('{rid}','{org}','{creator}','Regra sintetica','intelligent','restricted_access',{cam},'{"camera" if camera else "all"}','{channel}')"
def dispatch(did,rid=RA,org=OA,user=UA,source=SA,credit=None,status='matched'):
    cred=f"'{credit}'" if credit else 'null'
    return f"insert into aviso_dispatches(id,organization_id,rule_id,rule_ref_id,source_kind,source_id,channel,recipient_user_id,credit_usage_event_id,status) values('{did}','{org}','{rid}','{rid}','intelligent','{source}','sms','{user}',{cred},'{status}')"

def seed():
    ok(f"insert into auth.users(id) values('{UA}'),('{UB}'),('{VIEW}'),('{OUT}'),('{DUAL}');")
    ok(f"insert into organizations(id,name,slug,created_by) values('{OA}','LOCAL A','local-a','{UA}'),('{OB}','LOCAL B','local-b','{UB}');")
    ok(f"insert into organization_members values('{OA}','{VIEW}','viewer'),('{OA}','{DUAL}','admin'),('{OB}','{DUAL}','admin');")
    ok(f"insert into private.organization_auth_policies(organization_id,mfa_policy) values('{OA}','all'),('{OB}','all');")
    for i,org in [(1,OA),(2,OB)]:
      ok(f"insert into sites(id,organization_id,name) values('{uid(i,8)}','{org}','LOCAL SITE');")
      ok(f"insert into assistant_allowances(id,organization_id,source,period_start,period_end,included_interactions,expires_at) values('e0000000-0000-4000-8000-{i:012d}','{org}','manual',now()-interval '1 day',now()+interval '1 day',10000,now()+interval '2 days');")
    for camera,org,site in [(CA,OA,uid(1,8)),(CB,OB,uid(2,8)),(CA2,OA,uid(1,8))]:ok(f"insert into cameras(id,organization_id,site_id,name) values('{camera}','{org}','{site}','LOCAL CAMERA');")
    ok(f"insert into intelligent_alerts values('{SA}','{OA}','restricted_access','{CA}'),('{SB}','{OB}','restricted_access','{CB}'),('{SW}','{OA}','camera_low_quality','{CA2}');")
    ok(f"insert into assistant_usage_events values('{CR}','{OA}','completed','aviso:{D1}'),('{RELEASED}','{OA}','released','aviso:{uid(41,7)}'),('{CRB}','{OB}','completed','aviso:{uid(23,7)}');")
    for r,o,u,c in [(RA,OA,UA,CA),(RB,OB,UB,CB),(RDEL,OA,UA,CA),(RCAM,OA,UA,CA2)]:ok(rule(r,o,u,c))
    ok(dispatch(D1,credit=CR,status='accepted'))

class Audit(unittest.TestCase):
 def test_01_rls_other_org_hidden(self): self.assertEqual(ok(f"select count(*) from aviso_rules where organization_id='{OB}'",user=UA),'0')
 def test_02_mfa_denies_read_and_insert(self):
    self.assertEqual(ok('select count(*) from aviso_rules',user=UA,aal='aal1'),'0')
    deny(rule(uid(20,4),OA,UA,None),user=UA,aal='aal1')
 def test_03_viewer_cannot_create(self): deny(rule(uid(21,4),OA,VIEW,CA),user=VIEW)
 def test_04_owner_cannot_create_foreign_org(self): deny(rule(uid(22,4),OB,UA,None),user=UA)
 def test_05_cross_org_camera_denied(self): deny(rule(uid(23,4),OA,UA,CB),code='23514',user=UA)
 def test_06_rule_ownership_immutable(self): deny(f"update aviso_rules set created_by='{VIEW}' where id='{RA}'",code='23514',user=UA)
 def test_07_browser_cannot_enqueue(self): deny(dispatch(uid(20,7)),user=UA)
 def test_08_browser_cannot_write_binding(self):
    deny(f"insert into aviso_push_bindings(organization_id,user_id,app_id,origin,device_id,subscription_id,external_alias,consent_version,consented_at,expires_at) values('{OA}','{UA}','1cb0d906-83af-45b4-9763-38e4cc01cf4e','https://monitoria.cam',gen_random_uuid(),gen_random_uuid(),'synthetic',1,now(),now()+interval '1 day')",user=UA)
 def test_09_browser_cannot_read_phone_consents(self): deny('select * from aviso_recipient_consents',user=UA)
 def test_10_dispatch_cross_org_recipient_denied(self): deny(dispatch(uid(21,7),user=UB),code='23514')
 def test_11_dispatch_cross_org_source_denied(self): deny(dispatch(uid(22,7),source=SB),code='23514')
 def test_12_dispatch_cross_org_credit_denied(self): deny(dispatch(uid(23,7),credit=CRB),code='23514')
 def test_13_dispatch_identity_immutable(self): deny(f"update aviso_dispatches set source_id='{SW}' where id='{D1}'",code='23514')
 def test_14_budget_cannot_move_between_dual_admin_orgs(self):
    ok(f"insert into aviso_organization_limits(organization_id,updated_by) values('{OA}','{DUAL}')",user=DUAL)
    deny(f"update aviso_organization_limits set organization_id='{OB}',updated_by='{DUAL}' where organization_id='{OA}'",code='23514',user=DUAL)
 def test_15_delete_rule_preserves_history_and_dedup(self):
    did=uid(24,7);ok(dispatch(did,rid=RDEL))
    ok(f"delete from aviso_rules where id='{RDEL}'",user=UA)
    self.assertEqual(ok(f"select (rule_id is null)::text||':'||rule_ref_id from aviso_dispatches where id='{did}'"),f'true:{RDEL}')
    ok(rule(RDEL,OA,UA,CA))
    deny(dispatch(uid(25,7),rid=RDEL),code='23505')
 def test_16_concurrent_duplicate_enqueue_one_winner(self):
    r=uid(30,4);ok(rule(r,OA,UA,CA))
    def send(i):return sql('begin; '+dispatch(uid(30+i,7),rid=r)+'; select pg_sleep(0.15); commit;')
    with concurrent.futures.ThreadPoolExecutor(2) as pool: results=list(pool.map(send,[0,1]))
    self.assertEqual(sorted(x.returncode==0 for x in results),[False,True])
    self.assertTrue(any('23505' in x.stderr for x in results))
    self.assertEqual(ok(f"select count(*) from aviso_dispatches where rule_ref_id='{r}'"),'1')
 def test_17_camera_deletion_pauses_without_expansion(self):
    ok(f"update intelligent_alerts set camera_id=null where camera_id='{CA2}'; delete from cameras where id='{CA2}'")
    self.assertEqual(ok(f"select (camera_id is null)::text||':'||camera_scope||':'||status from aviso_rules where id='{RCAM}'"),'true:camera:paused')
 def test_18_credit_reuse_rejected(self):
    r=uid(40,4);ok(rule(r,OA,UA,CA))
    deny(dispatch(uid(40,7),rid=r,credit=CR,status='accepted'),code='23514')
    self.assertEqual(ok(f"select count(*) from aviso_dispatches where credit_usage_event_id='{CR}' and status='accepted'"),'1')
 def test_19_released_credit_rejected(self):
    r=uid(41,4);ok(rule(r,OA,UA,CA));deny(dispatch(uid(41,7),rid=r,credit=RELEASED,status='accepted'),code='23514')
 def test_20_wrong_code_camera_rejected(self):
    r=uid(42,4);ok(rule(r,OA,UA,CA));deny(dispatch(uid(42,7),rid=r,source=SW),code='23514')
 def test_21_rule_edit_allows_history_transition(self):
    r=uid(43,4);did=uid(43,7);ok(rule(r,OA,UA,CA));ok(dispatch(did,rid=r))
    ok(f"update aviso_rules set channel='whatsapp' where id='{r}'",user=UA)
    ok(f"update aviso_dispatches set status='manual_review' where id='{did}'"); ok(f"update aviso_rules set source_kind='operational',alert_code='camera_offline' where id='{r}'",user=UA);ok(f"update aviso_dispatches set status='failed' where id='{did}'")
 def test_22_binding_membership_enforced(self):
    deny(f"insert into aviso_push_bindings(organization_id,user_id,app_id,origin,device_id,subscription_id,external_alias,consent_version,consented_at,expires_at) values('{OA}','{UB}','1cb0d906-83af-45b4-9763-38e4cc01cf4e','https://monitoria.cam',gen_random_uuid(),gen_random_uuid(),'synthetic-cross-org',1,now(),now()-interval '1 day')",code='23514')
    self.assertEqual(ok(f"select count(*) from aviso_push_bindings",user=UA),'0')
    self.assertEqual(ok(f"select count(*) from aviso_push_bindings",user=UB),'0')
 def test_23_explicit_transaction_rollback(self):
    before=ok(f"select monthly_credit_cap from aviso_organization_limits where organization_id='{OA}'")
    ok(f"begin;update aviso_organization_limits set monthly_credit_cap=7 where organization_id='{OA}';rollback;")
    self.assertEqual(ok(f"select monthly_credit_cap from aviso_organization_limits where organization_id='{OA}'"),before)
 def test_24_no_delivery_objects(self):
    self.assertEqual(ok("select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname like '%aviso%'"),'0')


 def test_25_delete_users_creator_recipient_budget_binding_consent(self):
    creator,recipient=uid(70),uid(71)
    ok(f"insert into auth.users(id) values('{creator}'),('{recipient}'); insert into organization_members values('{OA}','{creator}','admin'),('{OA}','{recipient}','viewer')")
    r,d=uid(70,4),uid(70,7);ok(rule(r,OA,creator,CA));ok(dispatch(d,rid=r,user=recipient))
    ok(f"update aviso_organization_limits set updated_by='{creator}' where organization_id='{OA}'")
    ok(f"delete from auth.users where id='{creator}'")
    self.assertEqual(ok(f"select created_by is null from aviso_rules where id='{r}'"),'t')
    self.assertEqual(ok(f"select updated_by is null from aviso_organization_limits where organization_id='{OA}'"),'t')
    self.assertEqual(ok(f"select count(*) from aviso_dispatches where id='{d}'"),'1')
    ok(f"delete from auth.users where id='{recipient}'")
    self.assertEqual(ok(f"select count(*) from aviso_dispatches where id='{d}' and recipient_user_id is null"),'1')
 def test_26_credit_ledger_identity_immutable(self):
    deny(f"update assistant_usage_events set request_key='different' where id='{CR}'",code='23514')
 def test_27_release_allows_refund_and_rule_deletion(self):
    r,c,d=uid(90,4),uid(90,6),uid(90,7)
    ok(rule(r,OA,UA,CA));ok(f"insert into assistant_usage_events values('{c}','{OA}','reserved','aviso:{d}')")
    ok(dispatch(d,rid=r,credit=c,status='pending'));ok(f"update assistant_usage_events set status='released' where id='{c}'")
    ok(f"update aviso_dispatches set status='refunded' where id='{d}'")
    ok(f"delete from aviso_rules where id='{r}'",user=UA)
 def test_28_concurrent_release_and_accept_safe(self):
    r,c,d=uid(91,4),uid(91,6),uid(91,7)
    ok(rule(r,OA,UA,CA));ok(f"insert into assistant_usage_events values('{c}','{OA}','reserved','aviso:{d}')")
    ok(dispatch(d,rid=r,credit=c,status='pending'))
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
      a=pool.submit(sql,f"update aviso_dispatches set status='accepted' where id='{d}'")
      b=pool.submit(sql,f"update assistant_usage_events set status='released' where id='{c}'")
      self.assertNotEqual(a.result().returncode,0)
      self.assertEqual(b.result().returncode,0)
    self.assertEqual(ok(f"select d.status||':'||u.status from aviso_dispatches d join assistant_usage_events u on u.id=d.credit_usage_event_id where d.id='{d}'"),'pending:released')
 def test_29_creator_cannot_be_cleared(self):
    r=uid(92,4);ok(rule(r,OA,UA,CA))
    deny(f"update aviso_rules set created_by=null where id='{r}'",code='42501',user=UA)
 def test_30_rule_identity_immutable(self):
    r,d=uid(93,4),uid(93,7);ok(rule(r,OA,UA,CA));ok(dispatch(d,rid=r))
    deny(f"update aviso_dispatches set rule_id='{RB}' where id='{d}'",code='23514')
    deny(f"update aviso_dispatches set rule_id=null where id='{d}'",code='23514')

 def test_31_same_credit_concurrent_workers_one_dispatch(self):
    r,c,d=uid(95,4),uid(95,6),uid(95,7)
    ok(rule(r,OA,UA,CA));ok(f"insert into assistant_usage_events values('{c}','{OA}','completed','aviso:{d}')")
    def worker(recipient):return sql('begin;'+dispatch(d,rid=r,credit=c,user=recipient,status='accepted')+';select pg_sleep(.15);commit;')
    with concurrent.futures.ThreadPoolExecutor(2) as pool: results=list(pool.map(worker,[UA,VIEW]))
    self.assertEqual(sorted(x.returncode==0 for x in results),[False,True])
    self.assertTrue(any('23505' in x.stderr for x in results))
    self.assertEqual(ok(f"select count(*) from aviso_dispatches where credit_usage_event_id='{c}'"),'1')
 def test_32_deleted_recipient_preserves_financial_tombstone(self):
    r,c,d,u=uid(96,4),uid(96,6),uid(96,7),uid(96)
    ok(f"insert into auth.users(id) values('{u}');insert into organization_members values('{OA}','{u}','viewer')")
    ok(rule(r,OA,UA,CA));ok(f"insert into assistant_usage_events values('{c}','{OA}','completed','aviso:{d}')")
    ok(dispatch(d,rid=r,credit=c,user=u,status='accepted'))
    ok(f"delete from auth.users where id='{u}'")
    self.assertEqual(ok(f"select count(*) from aviso_dispatches where id='{d}' and recipient_user_id is null"),'1')
    deny(dispatch(d,rid=r,credit=c,user=UA,status='accepted'),code='23505')

 def test_33_delete_user_cascades_bindings_consents_membership(self):
    u,b,c=uid(97),uid(97,8),uid(97,9)
    ok(f"insert into auth.users(id) values('{u}');insert into organization_members values('{OA}','{u}','viewer')")
    ok(f"insert into aviso_push_bindings(id,organization_id,user_id,app_id,origin,device_id,subscription_id,external_alias,consent_version,consented_at,expires_at) values('{b}','{OA}','{u}','1cb0d906-83af-45b4-9763-38e4cc01cf4e','https://monitoria.cam',gen_random_uuid(),gen_random_uuid(),'synthetic-only',1,now(),now()+interval '1 day')")
    ok(f"insert into aviso_recipient_consents(id,organization_id,user_id,channel,phone_e164,consent_version,consent_source,consented_at,phone_verified_at) values('{c}','{OA}','{u}','whatsapp','5511999999999',1,'synthetic-test',now(),now())")
    ok(f"delete from auth.users where id='{u}'")
    self.assertEqual(ok(f"select count(*) from aviso_push_bindings where id='{b}'"),'0')
    self.assertEqual(ok(f"select count(*) from aviso_recipient_consents where id='{c}'"),'0')
    self.assertEqual(ok(f"select count(*) from organization_members where user_id='{u}'"),'0')
    self.assertEqual(ok('select count(*) from aviso_rules',user=u),'0')

class Additional(unittest.TestCase):
 def test_34_release_cannot_invalidate_completed_acceptance(self):
    deny(f"update assistant_usage_events set status='released' where id='{CR}'",code='23514')
    self.assertEqual(ok(f"select status from assistant_usage_events where id='{CR}'"),'completed')
 def test_35_uncertain_delivery_prevents_expiration(self):
    r,c,d=uid(101,4),uid(101,6),uid(101,7)
    ok(rule(r,OA,UA,CA));ok(f"insert into assistant_usage_events values('{c}','{OA}','reserved','aviso:{d}')")
    ok(dispatch(d,rid=r,credit=c,status='sending'))
    deny(f"update assistant_usage_events set status='released' where id='{c}'",code='23514')
    self.assertEqual(ok(f"select status from assistant_usage_events where id='{c}'"),'reserved')
    ok(f"update aviso_dispatches set status='failed' where id='{d}';update assistant_usage_events set status='released' where id='{c}';update aviso_dispatches set status='refunded' where id='{d}'")
    deny(f"update aviso_dispatches set status='sending' where id='{d}'",code='23514')
 def test_36_delete_receipt_and_financial_detachment_denied(self):
    deny(f"delete from aviso_dispatches where id='{D1}'",code='23514')
    deny(f"update aviso_dispatches set credit_usage_event_id=null where id='{D1}'",code='23514')
    deny(f"update aviso_dispatches set recipient_ref_id=gen_random_uuid() where id='{D1}'",code='23514')
    deny(f"update aviso_dispatches set recipient_user_id=null where id='{D1}'",code='23514')
 def test_37_unrelated_assistant_release_unaffected(self):
    c=uid(102,6);ok(f"insert into assistant_usage_events values('{c}','{OA}','reserved','assistant-unrelated');update assistant_usage_events set status='released' where id='{c}'")
    self.assertEqual(ok(f"select status from assistant_usage_events where id='{c}'"),'released')
 def test_38_source_camera_must_match_even_with_correct_code(self):
    r,source=uid(103,4),uid(103,5)
    ok(rule(r,OA,UA,CA));ok(f"insert into intelligent_alerts values('{source}','{OA}','restricted_access',null)")
    deny(dispatch(uid(103,7),rid=r,source=source),code='23514')
 def test_39_concurrent_completion_and_release_never_accept_released(self):
    r,c,d=uid(104,4),uid(104,6),uid(104,7)
    ok(rule(r,OA,UA,CA));ok(f"insert into assistant_usage_events values('{c}','{OA}','reserved','aviso:{d}')")
    ok(dispatch(d,rid=r,credit=c,status='pending'))
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
      a=pool.submit(sql,f"begin;update assistant_usage_events set status='completed' where id='{c}' and status='reserved';update aviso_dispatches set status='accepted' where id='{d}';commit;")
      b=pool.submit(sql,f"update assistant_usage_events set status='released' where id='{c}' and status='reserved'")
      pa,pb=a.result(),b.result()
    self.assertEqual(pb.returncode,0,pb.stderr)
    pair=ok(f"select d.status||':'||u.status from aviso_dispatches d join assistant_usage_events u on u.id=d.credit_usage_event_id where d.id='{d}'")
    self.assertIn(pair,['accepted:completed','pending:released'])
 def test_40_release_wins_before_worker_claim(self):
    r,c,d=uid(105,4),uid(105,6),uid(105,7)
    ok(rule(r,OA,UA,CA));ok(f"insert into assistant_usage_events values('{c}','{OA}','reserved','aviso:{d}')")
    ok(dispatch(d,rid=r,credit=c,status='pending'))
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
      a=pool.submit(sql,f"begin;update assistant_usage_events set status='released' where id='{c}';select pg_sleep(.2);commit;")
      import time;time.sleep(.05)
      b=pool.submit(sql,f"update aviso_dispatches set status='sending' where id='{d}'")
      self.assertEqual(a.result().returncode,0)
      self.assertNotEqual(b.result().returncode,0)
    self.assertEqual(ok(f"select status from aviso_dispatches where id='{d}'"),'pending')

 def test_41_sending_lock_blocks_concurrent_release(self):
    import time
    r,c,d=uid(106,4),uid(106,6),uid(106,7)
    ok(rule(r,OA,UA,CA));ok(f"insert into assistant_usage_events values('{c}','{OA}','reserved','aviso:{d}')")
    ok(dispatch(d,rid=r,credit=c,status='pending'))
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
      a=pool.submit(sql,f"set application_name='sending_lock_barrier';begin;update aviso_dispatches set status='sending' where id='{d}';select pg_sleep(.5);commit;")
      for _ in range(100):
        if ok("select count(*) from pg_stat_activity where application_name='sending_lock_barrier' and wait_event='PgSleep'")=='1':break
        time.sleep(.01)
      else:self.fail('worker never reached lock barrier')
      b=pool.submit(sql,f"update assistant_usage_events set status='released' where id='{c}' and status='reserved'")
      self.assertEqual(a.result().returncode,0)
      self.assertNotEqual(b.result().returncode,0)
    self.assertEqual(ok(f"select d.status||':'||u.status from aviso_dispatches d join assistant_usage_events u on u.id=d.credit_usage_event_id where d.id='{d}'"),'sending:reserved')
 def test_42_revocation_after_membership_removal(self):
    u,b,c=uid(107),uid(107,8),uid(107,9)
    ok(f"insert into auth.users(id) values('{u}');insert into organization_members values('{OA}','{u}','viewer')")
    ok(f"insert into aviso_push_bindings(id,organization_id,user_id,app_id,origin,device_id,subscription_id,external_alias,consent_version,consented_at,expires_at) values('{b}','{OA}','{u}','1cb0d906-83af-45b4-9763-38e4cc01cf4e','https://monitoria.cam',gen_random_uuid(),gen_random_uuid(),'synthetic',1,now(),now()+interval '1 day')")
    ok(f"insert into aviso_recipient_consents(id,organization_id,user_id,channel,phone_e164,consent_version,consent_source,consented_at,phone_verified_at) values('{c}','{OA}','{u}','sms','5511999999999',1,'synthetic',now(),now())")
    ok(f"delete from organization_members where user_id='{u}';update aviso_push_bindings set revoked_at=now() where id='{b}';update aviso_recipient_consents set revoked_at=now() where id='{c}'")
    deny(f"update aviso_push_bindings set revoked_at=null where id='{b}'",code='23514')
    deny(f"update aviso_recipient_consents set revoked_at=null where id='{c}'",code='23514')

 def test_43_channel_edit_cannot_duplicate_same_event(self):
    r,d=uid(108,4),uid(108,7)
    ok(rule(r,OA,UA,CA));ok(dispatch(d,rid=r))
    ok(f"update aviso_rules set channel='whatsapp' where id='{r}'")
    deny(dispatch(uid(109,7),rid=r).replace("'sms'","'whatsapp'"),code='23505')

if __name__=='__main__':seed();unittest.main(verbosity=2)

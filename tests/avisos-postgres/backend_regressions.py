"""PG17.6 functional backend, LOCAL SYNTHETIC DATA ONLY. No providers/network."""
import unittest,json,concurrent.futures,time
from financial_regressions import Finance,ok,sql,uid
S="set request.jwt.claims='{\"role\":\"service_role\"}';"
def svc(q):return ok(S+q)
class Backend(Finance):
 # Do not inherit the already-run financial test suite into this suite.
 def setUp(self):
  # Close scheduling metadata from previous independent cases, preserving receipts/ledger.
  ok("update private.aviso_outbox set reconciled_at=coalesce(reconciled_at,now()),outcome=coalesce(outcome,'cancelled');update aviso_dispatches set status='blocked' where status='pending';")
  super().setUp();self.session,self.device,self.event=[uid() for _ in range(3)]
  ok(f"insert into auth.sessions(id,user_id) values('{self.session}','{self.user}');insert into events(id,organization_id,camera_id,expires_at) values('{self.event}','{self.org}','{uid()}',now()+interval '1 day');update intelligent_alerts set evidence_event_ids=array['{self.event}'::uuid] where id='{self.source}';")
  ok("update private.aviso_runtime set enrollment_enabled=true,delivery_enabled=true,paid_enabled=true,global_daily_limit=10000")
  ok(f"update aviso_rules set status='active',daily_limit=30,monthly_credit_limit=30,created_at=now()-interval '1 day' where id='{self.rule}';insert into aviso_organization_limits(organization_id,monthly_credit_cap,daily_paid_message_cap) values('{self.org}',100,100);insert into aviso_rule_recipients(rule_id,organization_id,user_id) values('{self.rule}','{self.org}','{self.user}'),('{self.rule}','{self.org}','{self.other}');insert into aviso_recipient_consents(organization_id,user_id,channel,phone_e164,consent_version,consent_source,consented_at,phone_verified_at) values('{self.org}','{self.user}','sms','5511999999999',1,'LOCAL TEST',now(),now()),('{self.org}','{self.other}','sms','5511888888888',1,'LOCAL TEST',now(),now());")
 def enqueue(self,user=None):return svc(f"select public.aviso_enqueue('{self.rule}','{self.source}','{user or self.user}')")
 def claim_backend(self):return json.loads(svc("select public.aviso_claim()") or "null")
 def begin(self,d):return svc(f"select public.aviso_begin_send('{d['dispatchId']}','{d['claimToken']}')")
 def reconcile(self,d,outcome,receipt=None):
  if outcome=='rejected' and receipt is None:receipt='LOCAL REJECTION'
  return json.loads(svc(f"select public.aviso_reconcile('{d['dispatchId']}','{d['claimToken']}','{outcome}',{repr(receipt) if receipt else 'null'})"))
 def device_call(self,action,generation=None,subscription=None,user=None,org=None,session=None):
  return svc(f"select public.aviso_push_device('{action}','https://monitoria.cam','{self.device}',p_user=>'{user or self.user}',p_org=>'{org or self.org}',p_alias=>'mwp_{'a'*43}',p_generation=>{generation or 'null'},p_subscription=>{repr(subscription) if subscription else 'null'},p_session=>'{session or self.session}')")
 def test_backend_01_off(self):
  ok('update private.aviso_runtime set delivery_enabled=false,enrollment_enabled=false')
  self.assertEqual(svc('select public.aviso_claim()'),'');self.assertIn('"off": true',svc('select public.aviso_scan()'))
  self.assertNotEqual(sql(S+f"select public.aviso_enqueue('{self.rule}','{self.source}','{self.user}')").returncode,0)
  self.assertRaises(AssertionError,self.device_call,'prepare')
 def test_backend_02_durable_device_reload_revoke(self):
  a=json.loads(self.device_call('prepare'));b=json.loads(self.device_call('prepare'));self.assertEqual(a,b)
  sub=uid();self.assertTrue(json.loads(self.device_call('confirm',a['generation'],sub))['persisted']);self.assertEqual(json.loads(self.device_call('read')),a)
  self.device_call('revoke');self.assertEqual(self.device_call('read'),'');self.assertRaises(AssertionError,self.device_call,'confirm',a['generation'],sub)
  c=json.loads(self.device_call('prepare'));self.assertGreater(c['generation'],a['generation']);self.assertRaises(AssertionError,self.device_call,'confirm',a['generation'],sub)
 def test_backend_03_account_switch_and_stale_confirmation(self):
  a=json.loads(self.device_call('prepare'));s2=uid();ok(f"insert into auth.sessions(id,user_id) values('{s2}','{self.other}')")
  b=json.loads(self.device_call('prepare',user=self.other,session=s2));self.assertGreater(b['generation'],a['generation']);self.assertRaises(AssertionError,self.device_call,'confirm',a['generation'],uid())
 def test_backend_04_membership_exit(self):
  a=json.loads(self.device_call('prepare'));self.device_call('confirm',a['generation'],uid())
  ok(f"delete from organization_members where organization_id='{self.org}' and user_id='{self.user}'")
  self.assertEqual(ok(f"select count(*) from aviso_push_bindings where user_id='{self.user}' and revoked_at is null"),'0');self.assertRaises(AssertionError,self.device_call,'read')
 def test_backend_05_subscription_cannot_cross_account_or_device(self):
  a=json.loads(self.device_call('prepare'));sub=uid();self.device_call('confirm',a['generation'],sub)
  self.device=uid();a=json.loads(self.device_call('prepare'));self.assertRaises(AssertionError,self.device_call,'confirm',a['generation'],sub)
 def test_backend_06_concurrent_dedup(self):
  with concurrent.futures.ThreadPoolExecutor(4) as ex: ids=list(ex.map(lambda _:self.enqueue(),range(4)))
  self.assertEqual(len(set(ids)),1);self.assertEqual(ok(f"select count(*) from aviso_dispatches where organization_id='{self.org}'"),'1')
 def test_backend_07_exclusive_claim_and_one_credit(self):
  self.fund();self.enqueue();r2=uid()
  ok(f"insert into aviso_rules(id,organization_id,created_by,name,source_kind,alert_code,channel,status,created_at,daily_limit,monthly_credit_limit) select '{r2}',organization_id,created_by,'LOCAL SECOND RULE',source_kind,alert_code,channel,status,created_at,daily_limit,monthly_credit_limit from aviso_rules where id='{self.rule}';insert into aviso_rule_recipients(rule_id,organization_id,user_id) values('{r2}','{self.org}','{self.other}');")
  svc(f"select public.aviso_enqueue('{r2}','{self.source}','{self.other}')")
  with concurrent.futures.ThreadPoolExecutor(2) as ex:results=list(ex.map(lambda _:sql(S+'select public.aviso_claim()'),range(2)))
  self.assertEqual(sum(p.returncode==0 and 'claimToken' in p.stdout for p in results),1)
  self.assertEqual(ok(f"select count(*) from assistant_usage_events where organization_id='{self.org}' and status='reserved'"),'1')
 def test_backend_08_accept_idempotent_and_late_expired_package(self):
  self.fund('purchase');self.enqueue();d=self.claim_backend();self.assertTrue(self.begin(d));self.assertEqual(self.begin(d),'')
  self.expire_fund();self.assertEqual(self.reconcile(d,'unknown')['status'],'manual_review');self.assertEqual(self.remaining(),1)
  self.assertEqual(self.reconcile(d,'accepted','LOCAL ACK')['status'],'accepted');self.assertTrue(self.reconcile(d,'accepted','LOCAL ACK')['duplicate']);self.assertEqual(self.remaining(),0)
  self.assertRaises(AssertionError,self.reconcile,d,'rejected')
 def test_backend_09_definitive_rejection(self):
  self.fund();self.enqueue();d=self.claim_backend();self.begin(d);self.assertEqual(self.reconcile(d,'rejected')['status'],'refunded');self.assertEqual(self.remaining(),1);self.assertTrue(self.reconcile(d,'rejected')['duplicate'])
 def test_backend_10_unknown_holds_after_ttl_no_resend(self):
  self.fund();self.enqueue();d=self.claim_backend();self.begin(d);self.reconcile(d,'unknown')
  c=ok(f"select credit_usage_event_id from aviso_dispatches where id='{d['dispatchId']}'");self.ttl(c);self.expire_workers()
  self.assertEqual(ok(f"select status from assistant_usage_events where id='{c}'"),'reserved');self.assertEqual(self.begin(d),'');self.assertIsNone(self.claim_backend())
 def test_backend_11_revoke_after_claim(self):
  self.fund();self.enqueue();d=self.claim_backend();ok(f"update aviso_recipient_consents set revoked_at=now() where user_id='{self.user}'")
  self.assertEqual(self.begin(d),'');self.reconcile(d,'rejected');self.assertEqual(self.remaining(),1)
 def test_backend_12_rule_edit_or_delete_after_enqueue(self):
  self.fund();self.enqueue();ok(f"update aviso_rules set channel='whatsapp' where id='{self.rule}'")
  self.assertTrue(self.claim_backend()['blocked']);self.assertEqual(ok(f"select count(*) from assistant_usage_events where organization_id='{self.org}'"),'0')
 def test_backend_13_evidence_expired_or_cross_tenant(self):
  ok(f"update events set expires_at=now()-interval '1 second' where id='{self.event}'");self.assertRaises(AssertionError,self.enqueue)
  ok(f"update events set expires_at=now()+interval '1 day' where id='{self.event}'");self.enqueue();ok(f"delete from events where id='{self.event}'")
  self.assertTrue(self.claim_backend()['blocked'])
 def test_backend_14_limits_all_recipients_channels(self):
  ok(f"update aviso_rules set daily_limit=1 where id='{self.rule}'");self.enqueue();self.assertRaises(AssertionError,self.enqueue,self.other)
 def test_backend_15_claim_rollback(self):
  self.fund();self.enqueue();svc("begin;select public.aviso_claim();rollback;")
  self.assertEqual(ok(f"select count(*) from assistant_usage_events where organization_id='{self.org}'"),'0');self.assertIn('claimToken',self.claim_backend())
 def test_backend_16_crash_recovery(self):
  self.fund();self.enqueue();d=self.claim_backend();ok(f"update private.aviso_outbox set claimed_at=now()-interval '2 minutes' where dispatch_id='{d['dispatchId']}'")
  self.assertEqual(svc('select public.aviso_recover()'),'1');self.assertEqual(self.begin(d),'');self.assertEqual(self.remaining(),1)
 def test_backend_17_crash_after_begin_keeps_hold(self):
  self.fund();self.enqueue();d=self.claim_backend();self.begin(d);ok(f"update private.aviso_outbox set claimed_at=now()-interval '2 minutes' where dispatch_id='{d['dispatchId']}'")
  self.assertEqual(svc('select public.aviso_recover()'),'1');self.assertEqual(ok(f"select status from aviso_dispatches where id='{d['dispatchId']}'"),'manual_review');self.assertEqual(self.remaining(),1)
 def test_backend_18_scan_existing_sources_no_ia(self):
  result=json.loads(svc('select public.aviso_scan(100)'));self.assertGreaterEqual(result['enqueued'],1);self.assertEqual(json.loads(svc('select public.aviso_scan(100)'))['enqueued'],0)
 def test_backend_19_session_expiry_revokes_effective_device(self):
  a=json.loads(self.device_call('prepare'));self.device_call('confirm',a['generation'],uid());ok(f"delete from auth.sessions where id='{self.session}'")
  self.assertRaises(AssertionError,self.device_call,'confirm',a['generation'],uid());self.assertEqual(ok(f"select count(*) from private.aviso_push_devices where device_id='{self.device}'"),'0')
 def test_backend_20_unprivileged_rpcs(self):
  for role in ('anon','authenticated'):
   for command in ('select public.aviso_claim()','select public.aviso_recover()',f"select public.aviso_enqueue('{self.rule}','{self.source}','{self.user}')",'select * from private.aviso_outbox','select * from private.aviso_runtime'):
    self.assertNotEqual(sql(f'set role {role};'+command).returncode,0,command)
 def test_backend_21_soft_deleted_evidence(self):
  ok(f"update events set deleted_at=now() where id='{self.event}'");self.assertRaises(AssertionError,self.enqueue)
 def test_backend_22_budget_reduced_after_enqueue_and_claim(self):
  self.fund();self.enqueue();d=self.claim_backend();ok(f"update aviso_organization_limits set monthly_credit_cap=0 where organization_id='{self.org}'")
  self.assertEqual(self.begin(d),'');self.assertIn('refunded',svc(f"select public.aviso_cancel_unsent('{d['dispatchId']}','{d['claimToken']}')"));self.assertEqual(self.remaining(),1)
 def test_backend_23_stale_revoke_cannot_affect_new_generation(self):
  a=json.loads(self.device_call('prepare'));self.device_call('revoke');b=json.loads(self.device_call('prepare'))
  self.assertNotEqual(sql(S+f"select public.aviso_push_device('revoke','https://monitoria.cam','{self.device}',p_generation=>{a['generation']})").returncode,0)
  self.assertEqual(json.loads(self.device_call('read'))['generation'],b['generation'])
 def test_backend_24_mfa_policy_change(self):
  a=json.loads(self.device_call('prepare'));self.device_call('confirm',a['generation'],uid())
  ok(f"update private.user_auth_preferences set require_mfa=true where user_id='{self.user}'")
  self.assertRaises(AssertionError,self.device_call,'confirm',a['generation'],uid())
 def test_backend_25_account_delete_preserves_claim_history(self):
  self.fund();self.enqueue(self.other);d=self.claim_backend();ok(f"delete from auth.users where id='{self.other}'")
  self.assertEqual(self.begin(d),'');self.assertEqual(ok(f"select count(*) from aviso_dispatches where id='{d['dispatchId']}' and recipient_user_id is null"),'1')
  self.assertEqual(ok(f"select count(*) from assistant_usage_events where organization_id='{self.org}'"),'1')
 def test_backend_26_push_full_flow_and_session_expiry(self):
  ok(f"update aviso_rules set channel='push',monthly_credit_limit=0 where id='{self.rule}'")
  a=json.loads(self.device_call('prepare'));self.device_call('confirm',a['generation'],uid());self.enqueue();d=self.claim_backend()
  ok(f"update auth.sessions set not_after=now()-interval '1 second' where id='{self.session}'")
  self.assertEqual(self.begin(d),'');self.assertEqual(ok(f"select count(*) from assistant_usage_events where organization_id='{self.org}'"),'0')
 def test_backend_27_no_false_unsent_release(self):
  self.fund();self.enqueue();d=self.claim_backend();self.begin(d)
  self.assertEqual(svc(f"select public.aviso_cancel_unsent('{d['dispatchId']}','{d['claimToken']}')"),'')
  self.assertNotEqual(sql(S+f"select public.aviso_reconcile('{d['dispatchId']}','{d['claimToken']}','rejected')").returncode,0)
  self.assertEqual(self.remaining(),1)
 def test_backend_28_org_selection_rls_mfa(self):
  claims=json.dumps({'sub':self.user,'role':'authenticated','aal':'aal1','session_id':self.session})
  self.assertEqual(ok(f"set request.jwt.claims='{claims}';set role authenticated;select public.aviso_select_organization('{self.org}')"),self.org)
  self.assertNotEqual(sql(f"set request.jwt.claims='{claims}';set role authenticated;select public.aviso_select_organization('{uid()}')").returncode,0)
  ok(f"update private.user_auth_preferences set require_mfa=true where user_id='{self.user}'")
  self.assertNotEqual(sql(f"set request.jwt.claims='{claims}';set role authenticated;select public.aviso_select_organization('{self.org}')").returncode,0)
 def test_backend_29_evidence_access_recipient_tenant_mfa(self):
  self.fund();self.enqueue();d=self.claim_backend();self.begin(d);self.reconcile(d,'accepted','TEST ACK')
  receipt=ok(f"select evidence_receipt_id from aviso_dispatches where id='{d['dispatchId']}'")
  def read(user,org):
   claims=json.dumps({'sub':user,'role':'authenticated','aal':'aal1','session_id':self.session})
   return ok(f"set request.jwt.claims='{claims}';set role authenticated;select public.aviso_evidence_receipt('{receipt}','{org}')")
  self.assertIn(self.event,read(self.user,self.org));self.assertEqual(read(self.other,self.org),'');self.assertEqual(read(self.user,uid()),'')
  ok(f"update events set deleted_at=now() where id='{self.event}'");self.assertEqual(read(self.user,self.org),'')
 def test_backend_30_concurrent_reconcile_one_charge(self):
  self.fund('purchase');self.enqueue();d=self.claim_backend();self.begin(d)
  with concurrent.futures.ThreadPoolExecutor(3) as ex:results=list(ex.map(lambda _:self.reconcile(d,'accepted','SAME ACK'),range(3)))
  self.assertEqual(sum(not x['duplicate'] for x in results),1);self.assertEqual(self.remaining(),0)
 def test_backend_31_shared_device_reuses_revoked_subscription_preserving_outbox(self):
  ok(f"update aviso_rules set channel='push',monthly_credit_limit=0 where id='{self.rule}'")
  a=json.loads(self.device_call('prepare'));sub=uid();self.device_call('confirm',a['generation'],sub);d=self.enqueue();self.device_call('revoke')
  s2=uid();ok(f"insert into auth.sessions(id,user_id) values('{s2}','{self.other}')")
  b=json.loads(self.device_call('prepare',user=self.other,session=s2));self.assertTrue(json.loads(self.device_call('confirm',b['generation'],sub,user=self.other,session=s2))['persisted'])
  self.assertEqual(ok(f"select count(*) from private.aviso_outbox where dispatch_id='{d}' and binding_id is null and binding_generation is not null"),'1')
  self.assertTrue(self.claim_backend()['blocked'])
 def test_backend_32_generation_wins_over_same_session(self):
  a=json.loads(self.device_call('prepare'));self.device_call('revoke');b=json.loads(self.device_call('prepare'))
  self.assertRaises(AssertionError,self.device_call,'revoke',a['generation']);self.assertEqual(json.loads(self.device_call('read'))['generation'],b['generation'])
 def test_backend_33_push_account_delete_preserves_outbox(self):
  ok(f"update aviso_rules set channel='push',monthly_credit_limit=0 where id='{self.rule}'")
  s2=uid();ok(f"insert into auth.sessions(id,user_id) values('{s2}','{self.other}')")
  a=json.loads(self.device_call('prepare',user=self.other,session=s2));self.device_call('confirm',a['generation'],uid(),user=self.other,session=s2)
  d=self.enqueue(self.other);ok(f"delete from auth.users where id='{self.other}'")
  self.assertEqual(ok(f"select count(*) from private.aviso_outbox where dispatch_id='{d}' and binding_id is null"),'1');self.assertTrue(self.claim_backend()['blocked'])
 def test_backend_34_operational_source_and_wrong_camera(self):
  op=uid();ok(f"update aviso_rules set source_kind='operational',alert_code='camera_offline',channel='push',monthly_credit_limit=0 where id='{self.rule}';insert into operational_alerts(id,organization_id,alert_code,severity,status,dedupe_key,title,summary) values('{op}','{self.org}','camera_offline','info','open','LOCAL-{op}','LOCAL','LOCAL');")
  a=json.loads(self.device_call('prepare'));self.device_call('confirm',a['generation'],uid())
  self.source=op;self.enqueue();self.assertIn('claimToken',self.claim_backend())
 def test_backend_35_global_limit_and_organization_cap(self):
  ok('update private.aviso_runtime set global_daily_limit=0');self.assertRaises(AssertionError,self.enqueue)
  ok('update private.aviso_runtime set global_daily_limit=10000');ok(f"update aviso_organization_limits set daily_paid_message_cap=1 where organization_id='{self.org}'")
  self.enqueue();self.assertRaises(AssertionError,self.enqueue,self.other)
 def test_backend_36_organization_cap_across_rules(self):
  self.enqueue();r2=uid()
  ok(f"insert into aviso_rules(id,organization_id,created_by,name,source_kind,alert_code,channel,status,created_at,daily_limit,monthly_credit_limit) select '{r2}',organization_id,created_by,'LOCAL CAP RULE',source_kind,alert_code,channel,status,created_at,daily_limit,monthly_credit_limit from aviso_rules where id='{self.rule}';insert into aviso_rule_recipients(rule_id,organization_id,user_id) values('{r2}','{self.org}','{self.other}');update aviso_organization_limits set monthly_credit_cap=1 where organization_id='{self.org}'")
  p=sql(S+f"select public.aviso_enqueue('{r2}','{self.source}','{self.other}')");self.assertNotEqual(p.returncode,0);self.assertIn('organization_monthly_limit',p.stderr)
 def test_backend_37_cooldown_is_whole_rule_not_per_recipient(self):
  self.enqueue();p=sql(S+f"select public.aviso_enqueue('{self.rule}','{self.source}','{self.other}')")
  self.assertNotEqual(p.returncode,0);self.assertIn('cooldown_active',p.stderr)
# Run only new tests (Finance suite was run separately, with baseline proof).
if __name__=='__main__':
 suite=unittest.TestSuite(Backend(name) for name in unittest.defaultTestLoader.getTestCaseNames(Backend) if name.startswith('test_backend_'))
 result=unittest.TextTestRunner(verbosity=2).run(suite);raise SystemExit(not result.wasSuccessful())

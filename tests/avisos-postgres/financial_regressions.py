"""Native tests using real shared helpers and synthetic, tenant-specific funds only."""
import concurrent.futures, json, os, subprocess, time, unittest, uuid
DB=os.environ.get('AVISOS_TEST_DATABASE','postgres')
C=os.environ.get('AVISOS_TEST_CONTAINER','monitoria-pr33-reaudit-pg17')
assert C.startswith('monitoria-pr33-'), 'Only the owned local no-network container is allowed'
def sql(q):
 return subprocess.run(['docker','exec','-i',C,'psql','-X','-qAt','-U','postgres','-d',DB,'-v','ON_ERROR_STOP=1'],input="set statement_timeout='10s';set lock_timeout='4s';"+q,text=True,capture_output=True)
def ok(q):
 p=sql(q);assert p.returncode==0,p.stderr;return p.stdout.strip()
def uid():return str(uuid.uuid4())
class Finance(unittest.TestCase):
 def setUp(self):
  self.org,self.user,self.other,self.rule,self.source= [uid() for _ in range(5)]
  ok(f"insert into auth.users(id) values('{self.user}'),('{self.other}');insert into organizations(id,name,slug,created_by) values('{self.org}','LOCAL FINANCE','local-{self.org}','{self.user}');insert into organization_members(organization_id,user_id,role) values('{self.org}','{self.other}','viewer');")
  ok(f"insert into aviso_rules(id,organization_id,created_by,name,source_kind,alert_code,channel) values('{self.rule}','{self.org}','{self.user}','LOCAL FINANCE','intelligent','restricted_access','sms');insert into intelligent_alerts(id,organization_id,alert_code,severity,dedupe_key,title,summary,confidence,reason,recommendation,source_entity_type,source_entity_id,observed_at) values('{self.source}','{self.org}','restricted_access','info','local-{self.source}','LOCAL alert','LOCAL summary',0.5,'LOCAL reason','LOCAL recommendation','camera','{self.source}',now());")
 def fund(self,kind='allowance',count=1):
  self.kind=kind;self.fund_id=uid()
  aid=self.fund_id if kind=='allowance' else uid()
  ok(f"insert into assistant_allowances(id,organization_id,source,period_start,period_end,included_interactions,expires_at) values('{aid}','{self.org}','manual',now()-interval '2 days',now()+interval '1 day',{count if kind=='allowance' else 0},now()+interval '2 days');")
  if kind=='purchase':ok(f"insert into assistant_credit_purchases(id,organization_id,purchased_interactions,remaining_interactions,status,activated_at,valid_until) values('{self.fund_id}','{self.org}',{count},{count},'active',now(),now()+interval '1 day');")
 def reserve(self,d=None,actor=None):
  d=d or uid();p=sql(f"select private.reserve_assistant_interaction('{self.org}','aviso:{d}',p_actor_user_id=>'{actor or self.user}')");return d,p
 def claim(self,status='sending'):
  d,p=self.reserve();assert p.returncode==0,p.stderr;c=p.stdout.strip()
  ok(f"insert into aviso_dispatches(id,organization_id,rule_id,rule_ref_id,source_kind,source_id,channel,recipient_user_id,credit_usage_event_id) values('{d}','{self.org}','{self.rule}','{self.rule}','intelligent','{self.source}','sms','{self.user}','{c}');update aviso_dispatches set status='{status}' where id='{d}';")
  return d,c
 def ttl(self,c):ok(f"update assistant_usage_events set reservation_expires_at=now()-interval '1 second' where id='{c}';")
 def expire_fund(self):
  time.sleep(.02)
  if self.kind=='allowance':ok(f"update assistant_allowances set period_end=clock_timestamp()-interval '1 millisecond',expires_at=clock_timestamp()-interval '1 millisecond' where id='{self.fund_id}'")
  else:ok(f"update assistant_credit_purchases set valid_until=clock_timestamp()-interval '1 millisecond' where id='{self.fund_id}'")
 def complete(self,c):return json.loads(ok(f"select private.complete_assistant_interaction('{c}')"))
 def remaining(self):
  return int(ok(f"select {'included_interactions-used_interactions' if self.kind=='allowance' else 'remaining_interactions'} from {'assistant_allowances' if self.kind=='allowance' else 'assistant_credit_purchases'} where id='{self.fund_id}'"))
 def expire_workers(self):return json.loads(ok("set request.jwt.claims='{\"role\":\"service_role\"}';select public.expire_assistant_reservations()"))
 def test_01_capacity_after_ttl(self):
  self.fund();d,c=self.claim();self.ttl(c)
  d2,p=self.reserve(actor=self.other);self.assertNotEqual(p.returncode,0,'Old bug: expired inflight no longer occupies the only slot')
  balance=json.loads(ok(f"select private.assistant_balance_snapshot('{self.org}')"));self.assertEqual(balance['totalRemaining'],0);self.assertEqual(balance['includedReserved'],1)
 def test_02_complete_after_ttl_reports_persisted_state(self):
  self.fund();d,c=self.claim();self.ttl(c)
  result=self.complete(c);self.assertTrue(result['success'],'Old bug: returned released while row remained reserved')
  self.assertEqual(ok(f"select status from assistant_usage_events where id='{c}'"),'completed');self.assertEqual(self.remaining(),0)
 def test_03_late_allowance_ack_duplicate_and_rollback(self):
  self.fund();d,c=self.claim('manual_review');self.ttl(c);self.expire_fund()
  ok(f"begin;select private.complete_assistant_interaction('{c}');rollback;");self.assertEqual(self.remaining(),1)
  self.assertTrue(self.complete(c)['success']);self.assertTrue(self.complete(c)['duplicate']);self.assertEqual(self.remaining(),0)
  ok(f"update aviso_dispatches set status='accepted' where id='{d}'")
  self.assertEqual(ok(f"select private.release_assistant_interaction('{c}')"),'f')
 def test_04_late_purchase_ack_after_expiration_job(self):
  self.fund('purchase',3);d,c=self.claim();self.ttl(c);self.expire_fund()
  ok("set request.jwt.claims='{\"role\":\"service_role\"}';select public.process_assistant_credit_expirations();")
  self.assertEqual(self.remaining(),3);self.assertNotEqual(self.reserve()[1].returncode,0)
  balance=json.loads(ok(f"select private.assistant_balance_snapshot('{self.org}')"));self.assertEqual(balance['totalRemaining'],0);self.assertEqual(balance['purchasedRemaining'],0)
  self.assertTrue(self.complete(c)['success']);self.assertTrue(self.complete(c)['duplicate']);self.assertEqual(self.remaining(),2)
  ok("set request.jwt.claims='{\"role\":\"service_role\"}';select public.process_assistant_credit_expirations();")
  self.assertEqual(self.remaining(),0)
  self.assertEqual(ok(f"select count(*) from assistant_credit_ledger where usage_event_id='{c}'"),'1')
  self.assertEqual(ok(f"select sum(delta_interactions) from assistant_credit_ledger where purchase_id='{self.fund_id}'"),'-3')
 def test_05_release_unknown_and_definitive_rejection(self):
  self.fund();d,c=self.claim();self.ttl(c)
  self.assertEqual(ok(f"select private.release_assistant_interaction('{c}')"),'f');self.expire_workers()
  self.assertEqual(ok(f"select status from assistant_usage_events where id='{c}'"),'reserved')
  ok(f"update aviso_dispatches set status='failed' where id='{d}'")
  self.assertEqual(ok(f"select private.release_assistant_interaction('{c}')"),'t');self.assertEqual(ok(f"select private.release_assistant_interaction('{c}')"),'f')
  ok(f"update aviso_dispatches set status='refunded' where id='{d}'")
  self.assertNotEqual(sql(f"update aviso_dispatches set status='sending' where id='{d}'").returncode,0)
  self.assertEqual(self.remaining(),1);self.assertFalse(self.complete(c)['success'])
 def test_06_expired_before_send_and_normal_assistant(self):
  self.fund(count=3);d,p=self.reserve();c=p.stdout.strip();self.ttl(c)
  self.assertEqual(self.complete(c)['status'],'released');self.assertEqual(ok(f"select status from assistant_usage_events where id='{c}'"),'released')
  c=ok(f"select private.reserve_assistant_interaction('{self.org}','ordinary-{uid()}')")
  self.assertTrue(self.complete(c)['success']);self.assertTrue(self.complete(c)['duplicate']);self.assertEqual(self.remaining(),2)
 def test_07_concurrent_recipient_reservations(self):
  for kind in ['allowance','purchase']:
   with self.subTest(kind=kind):
    # Independent org each iteration, one slot shared by all recipients.
    self.setUp();self.fund(kind)
    with concurrent.futures.ThreadPoolExecutor(2) as pool:rs=list(pool.map(lambda i:self.reserve(actor=[self.user,self.other][i])[1],[0,1]))
    self.assertEqual(sum(p.returncode==0 for p in rs),1)
 def test_08_concurrent_complete_once(self):
  self.fund('purchase');d,c=self.claim();self.ttl(c);self.expire_fund()
  with concurrent.futures.ThreadPoolExecutor(2) as pool:rs=list(pool.map(lambda _:self.complete(c),[0,1]))
  self.assertTrue(all(r['success'] for r in rs));self.assertEqual(sum(r['duplicate'] for r in rs),1);self.assertEqual(self.remaining(),0)
 def test_09_hold_timestamp_and_funding_immutable(self):
  self.fund();d,c=self.claim()
  for q in [f"update aviso_dispatches set financial_hold_at=now()-interval '1 year' where id='{d}'",f"update assistant_usage_events set allowance_id=null where id='{c}'",f"update assistant_usage_events set status='released' where id='{c}'"]:
   self.assertNotEqual(sql(q).returncode,0)
 def test_10_release_complete_expire_concurrent(self):
  self.fund();d,c=self.claim();self.ttl(c)
  with concurrent.futures.ThreadPoolExecutor(3) as pool:
   fs=[pool.submit(self.complete,c),pool.submit(ok,f"select private.release_assistant_interaction('{c}')"),pool.submit(self.expire_workers)]
   self.assertTrue(fs[0].result()['success']);self.assertEqual(fs[1].result(),'f');fs[2].result()
  self.assertEqual(ok(f"select status from assistant_usage_events where id='{c}'"),'completed');self.assertEqual(self.remaining(),0)
 def test_11_claim_wait_cannot_backdate_hold(self):
  for kind in ['allowance','purchase']:
   with self.subTest(kind=kind):
    self.setUp();self.fund(kind);d,p=self.reserve();self.assertEqual(p.returncode,0);c=p.stdout.strip()
    ok(f"insert into aviso_dispatches(id,organization_id,rule_id,rule_ref_id,source_kind,source_id,channel,recipient_user_id,credit_usage_event_id) values('{d}','{self.org}','{self.rule}','{self.rule}','intelligent','{self.source}','sms','{self.user}','{c}');update assistant_usage_events set reservation_expires_at=clock_timestamp()+interval '1 second' where id='{c}'")
    table='assistant_allowances' if kind=='allowance' else 'assistant_credit_purchases'
    app='fund_barrier_'+kind
    with concurrent.futures.ThreadPoolExecutor(2) as pool:
     locker=pool.submit(sql,f"set application_name='{app}';begin;select id from {table} where id='{self.fund_id}' for update;select pg_sleep(1.5);commit;")
     for _ in range(100):
      if ok(f"select count(*) from pg_stat_activity where application_name='{app}' and wait_event='PgSleep'")=='1':break
      time.sleep(.01)
     else:self.fail('fund barrier not reached')
     attempt=pool.submit(sql,f"update aviso_dispatches set status='sending' where id='{d}'")
     self.assertEqual(locker.result().returncode,0)
     self.assertNotEqual(attempt.result().returncode,0)
    self.assertEqual(ok(f"select (financial_hold_at is null)::text||':'||status from aviso_dispatches where id='{d}'"),'true:matched')

 def _expiry_waits_for_committed_claim(self,kind):
  self.fund(kind);d,p=self.reserve();self.assertEqual(p.returncode,0);c=p.stdout.strip()
  ok(f"insert into aviso_dispatches(id,organization_id,rule_id,rule_ref_id,source_kind,source_id,channel,recipient_user_id,credit_usage_event_id) values('{d}','{self.org}','{self.rule}','{self.rule}','intelligent','{self.source}','sms','{self.user}','{c}')")
  if kind=='purchase':
   ok(f"update assistant_credit_purchases set valid_until=clock_timestamp()+interval '1 second' where id='{self.fund_id}'")
   expired=f"select valid_until<=clock_timestamp() from assistant_credit_purchases where id='{self.fund_id}'"
   job='process_assistant_credit_expirations'
  else:
   ok(f"update assistant_usage_events set reservation_expires_at=clock_timestamp()+interval '1 second' where id='{c}'")
   expired=f"select reservation_expires_at<=clock_timestamp() from assistant_usage_events where id='{c}'"
   job='expire_assistant_reservations'
  app='claim_expiry_barrier_'+kind
  with concurrent.futures.ThreadPoolExecutor(2) as pool:
   claim=pool.submit(sql,f"set application_name='{app}';begin;update aviso_dispatches set status='sending' where id='{d}';select pg_sleep(1.6);commit;")
   for _ in range(150):
    if ok(f"select count(*) from pg_stat_activity where application_name='{app}' and wait_event='PgSleep'")=='1':break
    time.sleep(.01)
   else:self.fail('claim did not reach funding/usage lock barrier')
   for _ in range(150):
    if ok(expired)=='t':break
    time.sleep(.01)
   else:self.fail('expiration clock barrier not reached')
   expiry=pool.submit(sql,"set request.jwt.claims='{\"role\":\"service_role\"}';select public."+job+'();')
   self.assertEqual(claim.result().returncode,0)
   result=expiry.result();self.assertEqual(result.returncode,0,result.stderr)
  self.assertEqual(ok(f"select status from assistant_usage_events where id='{c}'"),'reserved')
  self.assertEqual(self.remaining(),1)
  self.assertTrue(self.complete(c)['success']);self.assertEqual(self.remaining(),0)
 def test_12_purchase_expirer_rechecks_after_funding_wait(self):
  self._expiry_waits_for_committed_claim('purchase')
 def test_13_reservation_expirer_rechecks_after_usage_wait(self):
  self._expiry_waits_for_committed_claim('allowance')

if __name__=='__main__':
 import sys
 if '--expect-baseline-failures' in sys.argv:
  suite=unittest.TestSuite(Finance(name) for name in ['test_01_capacity_after_ttl','test_02_complete_after_ttl_reports_persisted_state'])
  result=unittest.TextTestRunner(verbosity=2).run(suite)
  assert len(result.failures)==2 and not result.errors, 'Expected exactly the two reproduced assertion failures'
  assert all('Old bug:' in detail for _,detail in result.failures)
  print('BASELINE: exactly both original financial defects reproduced, no unrelated errors')
 else:unittest.main(verbosity=2)

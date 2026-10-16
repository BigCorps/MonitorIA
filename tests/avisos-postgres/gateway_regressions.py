"""Integrated contract/financial port, PG17.6 LOCAL ONLY. Crypto/HTTP tested in TS/cross-repo harness."""
import json,unittest,concurrent.futures,time,hashlib
from backend_regressions import Backend,svc,ok,sql,uid,S

def lit(value):return "'"+str(value).replace("'","''")+"'"
class Gateway(Backend):
 def request(self,kind='allowance'):
  self.fund(kind);self.enqueue();self.dispatch=self.claim_backend();p=json.loads(self.begin(self.dispatch));self.permit=p
  self.body={'version':'monitoria.aviso.v1','messageId':p['dispatchId'],'organizationId':p['organizationId'],'ruleId':p['ruleId'],
   'evidenceReceiptId':p['receiptId'],'channel':p['channel'],'phoneE164':p['destination'],'alertCode':p['alertCode'],'cameraId':p['cameraId'],
   'lastObservedAt':p['observedAt'],'consentReference':p['consentReference']}
  self.raw=json.dumps(self.body,separators=(',',':'));self.digest=hashlib.sha256(self.raw.encode()).hexdigest()
  self.prepare(self.raw)
  return self.dispatch
 def prepare(self,raw):return json.loads(svc(f"select public.aviso_gateway_prepare('{self.dispatch['dispatchId']}','{self.dispatch['claimToken']}',{lit(raw)})"))
 def post(self):return svc(f"select public.aviso_gateway_post_once('{self.dispatch['dispatchId']}','{self.dispatch['claimToken']}')")
 def proof(self,state='accepted',revision=3,**overrides):
  return {'version':'monitoria.aviso.result.v1','messageId':self.dispatch['dispatchId'],'organizationId':self.org,'requestDigest':self.digest,'channel':'sms',
   'state':state,'revision':revision,'providerMessageId':'synthetic.provider.001' if state=='accepted' else None,
   'reasonCode':'provider_rejected' if state=='rejected' else None,'duplicate':True,**overrides}
 def apply_sql(self,proof):return f"select public.aviso_gateway_apply_result('{self.dispatch['dispatchId']}','{self.dispatch['claimToken']}',{lit(json.dumps(proof))},'{('a'*64)}',extract(epoch from now())::bigint::text)"
 def apply(self,proof):return json.loads(svc(self.apply_sql(proof)))
 def authorize(self):return svc(f"select public.aviso_gateway_authorize('{self.dispatch['dispatchId']}','{self.org}','{self.digest}')")
 def test_gateway_01_canonical_request_and_once(self):
  self.request();self.assertEqual(self.prepare(self.raw)['requestDigest'],self.digest)
  bad={**self.body,'title':'arbitrary'};self.assertRaises(AssertionError,self.prepare,json.dumps(bad))
  with concurrent.futures.ThreadPoolExecutor(12) as ex:results=list(ex.map(lambda _:self.post(),range(12)))
  self.assertEqual(sum(bool(r) for r in results),1);self.assertEqual(self.authorize(),'t')
  self.assertEqual(ok(f"select request_body is null from private.aviso_gateway_requests where dispatch_id='{self.dispatch['dispatchId']}'"),'t')
 def test_gateway_02_late_hold_and_expired_funding(self):
  self.request('purchase');self.post();d=self.dispatch['dispatchId']
  ok(f"update assistant_usage_events u set reservation_expires_at=d.financial_hold_at+interval '100 milliseconds' from aviso_dispatches d where d.id='{d}' and u.id=d.credit_usage_event_id")
  time.sleep(.15);self.expire_fund();self.expire_workers();self.assertEqual(self.authorize(),'t')
  self.apply(self.proof('ack_unknown',2));self.assertEqual(self.remaining(),1)
  self.assertEqual(self.apply(self.proof())['status'],'accepted');self.assertEqual(self.remaining(),0)
  self.assertTrue(self.apply(self.proof())['duplicate']);self.assertEqual(self.remaining(),0)
 def test_gateway_03_concurrent_single_debit(self):
  self.request();self.post()
  with concurrent.futures.ThreadPoolExecutor(12) as ex:results=list(ex.map(lambda _:self.apply(self.proof()),range(12)))
  self.assertEqual(sum(not r['duplicate'] for r in results),1);self.assertEqual(self.remaining(),0)
 def test_gateway_04_unknown_not_release_and_terminal_conflict(self):
  self.request();self.post();self.apply(self.proof('in_progress',1));self.apply(self.proof('ack_unknown',2))
  self.assertEqual(self.remaining(),1);self.assertRaises(AssertionError,self.apply,self.proof('in_progress',3))
  self.assertEqual(self.apply(self.proof('rejected',3))['status'],'refunded');self.assertEqual(self.remaining(),1)
  self.assertRaises(AssertionError,self.apply,self.proof('accepted',4))
 def test_gateway_05_wrong_tenant_digest_channel(self):
  self.request();self.post()
  for changes in ({'organizationId':uid()},{'requestDigest':'b'*64},{'channel':'whatsapp'},{'messageId':uid()}):
   self.assertRaises(AssertionError,self.apply,self.proof(**changes))
  self.assertEqual(self.remaining(),1)
 def test_gateway_06_proof_ledger_history_rollback(self):
  self.request();self.post();svc('begin;'+self.apply_sql(self.proof())+';rollback;')
  self.assertEqual(self.remaining(),1);self.assertEqual(ok(f"select gateway_revision from private.aviso_gateway_requests where dispatch_id='{self.dispatch['dispatchId']}'"),'0')
  self.apply(self.proof());self.assertEqual(self.remaining(),0)
 def test_gateway_07_late_obligation_survives_revocation_and_source_delete(self):
  self.request();self.post();self.apply(self.proof('ack_unknown',2))
  ok(f"update aviso_recipient_consents set revoked_at=now() where organization_id='{self.org}';delete from intelligent_alerts where id='{self.source}';delete from aviso_rules where id='{self.rule}'")
  self.assertEqual(self.authorize(),'f');self.assertEqual(self.apply(self.proof())['status'],'accepted');self.assertEqual(self.remaining(),0)
 def test_gateway_08_final_authorization_revalidates_optin_and_evidence(self):
  self.request();self.post();self.assertEqual(self.authorize(),'t')
  ok(f"update aviso_rule_recipients set revoked_at=now() where rule_id='{self.rule}'");self.assertEqual(self.authorize(),'f')
  ok(f"update aviso_rule_recipients set revoked_at=null where rule_id='{self.rule}';update events set deleted_at=now() where id='{self.event}'");self.assertEqual(self.authorize(),'f')
 def test_gateway_09_unprivileged_cannot_write_or_authorize(self):
  self.request();self.post()
  for role in ('anon','authenticated'):
   for command in (f"select public.aviso_gateway_authorize('{self.dispatch['dispatchId']}','{self.org}','{self.digest}')",'select * from private.aviso_gateway_requests',self.apply_sql(self.proof())):
    self.assertNotEqual(sql(f'set role {role};'+command).returncode,0)
 def test_gateway_10_query_pending_never_returns_raw_contact(self):
  self.request();self.post();self.apply(self.proof('ack_unknown',2));pending=json.loads(svc('select public.aviso_gateway_pending(50)'))
  self.assertIn(self.dispatch['dispatchId'],[r['dispatchId'] for r in pending]);self.assertNotIn('phone',json.dumps(pending));self.assertNotIn('5511999999999',json.dumps(pending))
 def test_gateway_11_unposted_request_cannot_settle_and_digest_immutable(self):
  self.request();self.assertRaises(AssertionError,self.apply,self.proof())
  self.assertNotEqual(sql(f"update private.aviso_gateway_requests set request_digest='{'c'*64}' where dispatch_id='{self.dispatch['dispatchId']}'").returncode,0)
 def test_gateway_12_final_source_resolution_blocks(self):
  self.request();self.post();ok(f"update intelligent_alerts set status='resolved' where id='{self.source}'")
  self.assertEqual(self.authorize(),'f')
if __name__=='__main__':
 suite=unittest.TestSuite(Gateway(n) for n in unittest.defaultTestLoader.getTestCaseNames(Gateway) if n.startswith('test_gateway_'))
 result=unittest.TextTestRunner(verbosity=2).run(suite);raise SystemExit(not result.wasSuccessful())

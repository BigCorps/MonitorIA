"""Differential real-helper contract: same non-Avisos cases, old and corrected SQL."""
import financial_regressions as f
import json

def run(db):
 f.DB=db;out={}
 t=f.Finance();t.setUp();t.fund(count=4)
 credit=f.ok(f"select private.reserve_assistant_interaction('{t.org}','ordinary-{f.uid()}')")
 balance=json.loads(f.ok(f"select private.assistant_balance_snapshot('{t.org}')"))
 out['reservedBalance']={k:balance[k] for k in ['includedTotal','includedReserved','includedRemaining','totalRemaining']}
 assert out['reservedBalance']=={'includedTotal':4,'includedReserved':1,'includedRemaining':3,'totalRemaining':3}
 assert t.complete(credit)['success'];assert t.complete(credit)['duplicate'];assert t.remaining()==3
 out['completedRemaining']=t.remaining()
 c=f.ok(f"select private.reserve_assistant_interaction('{t.org}','ordinary-{f.uid()}')")
 out['release']=[f.ok(f"select private.release_assistant_interaction('{c}')"),f.ok(f"select private.release_assistant_interaction('{c}')")]
 assert out['release']==['t','f']
 c=f.ok(f"select private.reserve_assistant_interaction('{t.org}','ordinary-{f.uid()}')");t.ttl(c)
 out['expiredComplete']=t.complete(c)['status'];assert out['expiredComplete']=='released'
 c=f.ok(f"select private.reserve_assistant_interaction('{t.org}','ordinary-{f.uid()}')");t.ttl(c);t.expire_workers()
 out['expiryStatus']=f.ok(f"select status from assistant_usage_events where id='{c}'");assert out['expiryStatus']=='released'
 p=f.Finance();p.setUp();p.fund('purchase',3)
 c=f.ok(f"select private.reserve_assistant_interaction('{p.org}','ordinary-{f.uid()}')")
 assert p.complete(c)['success'];assert p.complete(c)['duplicate'];out['purchaseRemaining']=p.remaining();assert out['purchaseRemaining']==2
 p.expire_fund()
 for _ in range(2):f.ok("set request.jwt.claims='{\"role\":\"service_role\"}';select public.process_assistant_credit_expirations()")
 out['purchaseExpired']=f.ok(f"select status||':'||remaining_interactions::text from assistant_credit_purchases where id='{p.fund_id}'")
 out['purchaseLedger']=f.ok(f"select count(*)::text||':'||sum(delta_interactions)::text from assistant_credit_ledger where purchase_id='{p.fund_id}'")
 assert out['purchaseExpired']=='expired:0' and out['purchaseLedger']=='2:-3'
 return out
old=run('baseline');new=run('postgres');assert old==new,(old,new)
print('PASS: original and corrected helpers have identical non-Avisos balances, completion, release, reservation expiry and purchase expiry')
print(json.dumps(new,sort_keys=True))

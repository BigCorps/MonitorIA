import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { firstOnboardingWorkspaceId } from "../src/lib/first-onboarding-workspace";
import { managedAssistedSetupState } from "../src/lib/managed-assisted-setup";
import { isReferralReference } from "../src/partners/partner-gate";

test("unknown click is preserved for review but never accepted as a confirmed code",()=>{
 assert.equal(isReferralReference("a".repeat(24)),true);
 assert.equal(isReferralReference("pending:parceiro-a"),true);
 for (const x of ["pending:","pending:../foo","pending:abc?x=y","A".repeat(24),"random","pending:"+"a".repeat(65)]) assert.equal(isReferralReference(x),false);
});

test("durable first workspace intent, queue outage, original RLS, retries and stale lease isolation",async()=>{
 const db=new PGlite();
 const uid=(n:number)=>"00000000-0000-0000-0000-"+n.toString().padStart(12,"0");
 const code="a".repeat(24);
 const query=async(sql:string,args:unknown[]=[])=>(await db.query(sql,args)).rows as Record<string,any>[];
 const one=async(sql:string,args:unknown[]=[])=>(await query(sql,args))[0];
 const asUser=async(n:number)=>{await db.exec("RESET ROLE; SET ROLE authenticated;");await query("select set_config('request.jwt.claim.sub',$1,false)",[uid(n)]);};
 const admin=async()=>db.exec("RESET ROLE; SET ROLE service_role;");
 const reserve=(n:number,reference=code,source="direct")=>one("insert into monitoria_referral_intents(organization_id,owner_id,referral_reference,source,expires_at) values($1,$2,$3,$4,now()+interval '29 days') returning organization_id",[firstOnboardingWorkspaceId(uid(n)),uid(n),reference,source]);
 const newWorkspace=(n:number,slug:string)=>one("insert into organizations(id,name,slug,created_by) values($1,'Empresa',$2,$3) returning id",[firstOnboardingWorkspaceId(uid(n)),slug,uid(n)]);
 const materialize=()=>one("select monitoria_materialize_referral_intents(10) processed");
 try {
  // Match the live org INSERT/SELECT RLS and ordinary bootstrap execution
  // surface; other production triggers represented by a synthetic marker.
  await db.exec(`
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  CREATE SCHEMA auth; CREATE SCHEMA private;
  CREATE TABLE auth.users(id uuid primary key,email_confirmed_at timestamptz);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
  GRANT USAGE ON SCHEMA auth TO authenticated,service_role;
  GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated,service_role;
  CREATE TABLE public.organizations(id uuid primary key default gen_random_uuid(),name text not null,slug text unique not null,created_by uuid not null,created_at timestamptz not null default now());
  CREATE TABLE public.organization_members(organization_id uuid references organizations(id),user_id uuid);
  CREATE TABLE public.existing_bootstrap_marker(organization_id uuid primary key references organizations(id));
  CREATE TABLE public.trial_runs(organization_id uuid,status text,capture_started_at timestamptz,capture_ends_at timestamptz);
  CREATE TABLE public.billing_accounts(organization_id uuid primary key,status text,metadata jsonb);
  CREATE TABLE public.billing_invoices(id uuid primary key,organization_id uuid,status text,paid_at timestamptz,total_cents integer,service_period_start timestamptz,service_period_end timestamptz);
  CREATE TABLE public.billing_invoice_items(invoice_id uuid,organization_id uuid,camera_id uuid,item_type text,service_start timestamptz,service_end timestamptz,total_amount_cents integer,quantity integer);
  CREATE TABLE public.camera_subscriptions(camera_id uuid primary key,organization_id uuid,status text,current_period_start timestamptz,current_period_end timestamptz);
  CREATE TABLE public.vip_contracts(organization_id uuid,status text,paid_at timestamptz,base_period_start timestamptz,base_period_end timestamptz,contracted_camera_count integer);
  GRANT SELECT ON trial_runs,billing_accounts,billing_invoices,billing_invoice_items,camera_subscriptions,vip_contracts TO service_role;
  ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;
  CREATE POLICY organizations_insert_self ON organizations FOR INSERT TO authenticated WITH CHECK(created_by=auth.uid());
  CREATE POLICY organizations_select_member ON organizations FOR SELECT TO authenticated USING(created_by=auth.uid());
  CREATE POLICY members_select_self ON organization_members FOR SELECT TO authenticated USING(user_id=auth.uid());
  GRANT SELECT,INSERT ON organizations TO authenticated;
  GRANT SELECT ON organizations,organization_members TO service_role;
  GRANT SELECT ON organization_members TO authenticated;
  CREATE FUNCTION private.bootstrap_test() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
   BEGIN INSERT INTO public.organization_members VALUES(NEW.id,NEW.created_by);
   INSERT INTO public.existing_bootstrap_marker VALUES(NEW.id); RETURN NEW; END $$;
  CREATE TRIGGER organizations_bootstrap_defaults AFTER INSERT ON organizations FOR EACH ROW EXECUTE FUNCTION private.bootstrap_test();
  `);
  await db.exec(fs.readFileSync(new URL("../docs/operations/referrals/monitoria-outbox-candidate.sql",import.meta.url),"utf8"));
  for(let n=1;n<=7;n++) await query("insert into auth.users values($1,$2)",[uid(n),n===4?null:"2026-12-16T00:00:00Z"]);
  await db.exec("SET ROLE anon;");
  await assert.rejects(reserve(1),{code:"42501"});
  await assert.rejects(query("select * from monitoria_referral_outbox"),{code:"42501"});
  await asUser(1);
  await assert.rejects(reserve(1),{code:"42501"});
  await assert.rejects(materialize(),{code:"42501"});
  await admin();
  await reserve(1);
  await reserve(2,"pending:parceiro-b","seller_invite");
  await assert.rejects(reserve(4),{code:"42501"}); // unverified
  await assert.rejects(reserve(5,"invalid_ref"),{code:"23514"});
  await assert.rejects(reserve(1,"b".repeat(24)),{code:"23505"}); // no overwrite
  await asUser(1);
  const a=await newWorkspace(1,"a");
  assert.ok(a.id);
  await assert.rejects(query("select * from monitoria_referral_intents"),{code:"42501"});
  await assert.rejects(query("select * from monitoria_referral_outbox"),{code:"42501"});
  await assert.rejects(query("select * from monitoria_claim_referral_outbox(5)"),{code:"42501"});
  await assert.rejects(query("select monitoria_review_referral_outbox($1,$2,$3,$4,$5)",[a.id,uid(1),code,code,"Teste de negação"]),{code:"42501"});
  // Simulate queue unavailable (not just hub unavailable): ordinary signup still works.
  await db.exec("RESET ROLE; ALTER TABLE monitoria_referral_outbox RENAME TO queue_offline;");
  await asUser(2);
  await assert.rejects(newWorkspace(2,"a"),{code:"23505"}); // reserved UUID survives slug collision
  const b=await newWorkspace(2,"b");
  await asUser(3);
  const ordinary=await one("insert into organizations(name,slug,created_by) values('Normal','normal',$1) returning id",[uid(3)]);
  await db.exec("RESET ROLE; ALTER TABLE queue_offline RENAME TO monitoria_referral_outbox;");
  await admin();
  await assert.rejects(reserve(3),{code:"42501"}); // no retroactive
  assert.equal((await materialize()).processed,2);
  assert.equal((await materialize()).processed,0);
  await db.exec("RESET ROLE;");
  assert.equal((await one("select count(*)::int n from organizations")).n,3);
  assert.equal((await one("select count(*)::int n from existing_bootstrap_marker")).n,3);
  assert.equal((await one("select count(*)::int n from monitoria_referral_outbox")).n,2);
  assert.equal((await one("select state from monitoria_referral_outbox where organization_id=$1",[b.id])).state,"review_required");
  assert.equal((await query("select * from monitoria_referral_outbox where organization_id=$1",[ordinary.id])).length,0);
  await admin();
  assert.equal((await query("select * from monitoria_claim_referral_outbox(5)")).length,0); // no unverified delivery
  assert.equal((await one("select last_error from monitoria_referral_outbox where organization_id=$1",[b.id])).last_error,"seller_conflict");
  const review=(id:string,ref:string,approved:string|null,root:string|null=approved?"00000050":null)=>one("select monitoria_review_referral_outbox($1,$2,$3,$4,'Origem conferida manualmente',$5) ok",[id,uid(99),ref,approved,root]);
  await assert.rejects(review(a.id,code,code,null)); // verified identity required
  assert.equal((await review(a.id,code,"b".repeat(24))).ok,false); // cannot change validated first touch
  assert.equal((await review(a.id,code,code)).ok,true);
  const first=await one("select * from monitoria_claim_referral_outbox(5)");
  assert.equal(first.organization_id,a.id);
  assert.equal((await query("select * from monitoria_claim_referral_outbox(5)")).length,0); // overlapping cron
  const finish=(lease:string,outcome:string,hubId:string|null)=>one("select monitoria_finish_referral_outbox($1,$2,$3,$4) ok",[a.id,lease,outcome,hubId]);
  assert.equal((await finish(uid(90),"delivered",uid(91))).ok,false);
  assert.equal((await finish(first.lease_id,"hub_unavailable",null)).ok,true);
  assert.equal((await query("select * from monitoria_claim_referral_outbox(5)")).length,0); // backoff
  await query("update monitoria_referral_outbox set next_attempt_at=now()-interval '1 minute' where organization_id=$1",[a.id]);
  const second=await one("select * from monitoria_claim_referral_outbox(5)");
  await query("update monitoria_referral_outbox set lease_until=now()-interval '1 minute' where organization_id=$1",[a.id]);
  const third=await one("select * from monitoria_claim_referral_outbox(5)");
  assert.notEqual(second.lease_id,third.lease_id);
  assert.equal((await finish(second.lease_id,"delivered",uid(91))).ok,false); // stale completion
  assert.equal((await finish(third.lease_id,"delivered",uid(91))).ok,true);
  const stored=await one("select state,attempts,hub_referral_id from monitoria_referral_outbox where organization_id=$1",[a.id]);
  assert.deepEqual(stored,{state:"delivered",attempts:3,hub_referral_id:uid(91)});
  assert.equal((await query("select * from monitoria_claim_referral_outbox(5)")).length,0);
  const metrics=(scope:unknown)=>one("SELECT monitoria_referral_business_metrics($1::jsonb) m",[JSON.stringify(scope)]);
  const scope=[{organization_id:a.id,referral_id:uid(91)}];
  assert.equal((await metrics([{organization_id:a.id,referral_id:uid(92)}])).m,null);
  assert.equal((await metrics([...scope,...scope])).m,null);
  assert.deepEqual((await metrics([])).m,{trial:0,paidCustomers:0,contractedCameras:0});
  await db.exec("RESET ROLE;");
  await query("INSERT INTO trial_runs VALUES($1,'running',now()-interval '1 hour',now()+interval '1 hour')",[a.id]);
  await query("INSERT INTO camera_subscriptions VALUES($1,$2,'active',now()-interval '1 day',now()+interval '1 day')",[uid(200),a.id]);
  await admin();
  assert.deepEqual((await metrics(scope)).m,{trial:1,paidCustomers:null,contractedCameras:null}); // no confirmed receipt
  await db.exec("RESET ROLE;");
  await query("INSERT INTO billing_invoices VALUES($1,$2,'paid',now()-interval '1 day',3990,now()-interval '1 day',now()+interval '1 day')",[uid(201),a.id]);
  await query("INSERT INTO billing_invoice_items VALUES($1,$2,$3,'camera_subscription',null,null,0,1),($1,$2,$3,'addon',null,null,3990,1)",[uid(201),a.id,uid(200)]);
  await admin();
  assert.deepEqual((await metrics(scope)).m,{trial:1,paidCustomers:null,contractedCameras:null}); // paid invoice, but zero camera item
  await db.exec("RESET ROLE;");
  await query("UPDATE billing_invoice_items SET total_amount_cents=3990 WHERE item_type='camera_subscription'");
  await admin();
  assert.deepEqual((await metrics(scope)).m,{trial:1,paidCustomers:1,contractedCameras:1});
  await db.exec("RESET ROLE;");
  await query("DELETE FROM camera_subscriptions");
  await query("INSERT INTO vip_contracts VALUES($1,'active',now()-interval '1 day',now()-interval '1 day',now()+interval '1 day',10)",[a.id]);
  await admin();
  assert.deepEqual((await metrics(scope)).m,{trial:1,paidCustomers:1,contractedCameras:10});
  await db.exec("RESET ROLE;");
  await query("INSERT INTO billing_accounts VALUES($1,'active',$2::jsonb)",[a.id,JSON.stringify({managedMonthly:{version:1,cameraCount:10}})]);
  await admin();
  assert.deepEqual((await metrics(scope)).m,{trial:1,paidCustomers:null,contractedCameras:null}); // generic invoice not managed proof
  await db.exec("RESET ROLE;");
  await query("DELETE FROM trial_runs");
  await query("DELETE FROM billing_invoice_items;"); await query("DELETE FROM billing_invoices");
  const trialStart=new Date(Date.now()-3600000).toISOString(),trialEnd=new Date(Date.parse(trialStart)+86400000).toISOString();
  const validManaged={
    source:"managed_monthly",managedOperationalDashboard:true,max_cameras:2,
    managedMonthly:{version:1,monthlyAmountCents:27990,cameraCount:2,siteCount:1,cameraIds:[uid(200),uid(201)]},
    managedAssistedSetup:{version:1,enabled:true,trialHours:24,state:"trial_active",trialStartedAt:trialStart,trialEndsAt:trialEnd}
  };
  const managedTrial=(metadata:unknown,status="active")=>one("SELECT monitoria_referral_managed_trial($1::jsonb,$2) m",[JSON.stringify(metadata),status]);
  const invalidManaged=[
    {...validManaged,managedOperationalDashboard:false},
    {...validManaged,max_cameras:1},
    {...validManaged,source:"other"},
    {...validManaged,managedMonthly:{...validManaged.managedMonthly,monthlyAmountCents:0}},
    {...validManaged,managedMonthly:{...validManaged.managedMonthly,cameraCount:2.5}},
    {...validManaged,managedMonthly:{...validManaged.managedMonthly,cameraIds:[uid(200),uid(200)]}},
    {...validManaged,managedMonthly:{...validManaged.managedMonthly,cameraIds:[uid(200),"invalid"]}},
    {...validManaged,managedMonthly:{...validManaged.managedMonthly,siteCount:3}},
    {...validManaged,managedMonthly:{...validManaged.managedMonthly,version:"1"}},
    {...validManaged,managedAssistedSetup:{...validManaged.managedAssistedSetup,enabled:false}},
    {...validManaged,managedAssistedSetup:{...validManaged.managedAssistedSetup,trialHours:48}},
    {...validManaged,managedAssistedSetup:{...validManaged.managedAssistedSetup,state:"unknown"}},
    {managedAssistedSetup:validManaged.managedAssistedSetup},
  ];
  assert.equal(managedAssistedSetupState(validManaged,"active"),"trial_active");
  assert.equal((await managedTrial(validManaged)).m,true);
  for(const bad of invalidManaged){
    assert.equal(managedAssistedSetupState(bad,"active"),null);
    assert.equal((await managedTrial(bad)).m,null);
  }
  // Invalid displacement must not throw or invalidate the whole RPC response.
  const invalidZoneMetadata = ["trialStartedAt","trialEndsAt"].flatMap(key =>
    ["+99:00","-99:00","+16:00","+05:99"].map(offset=>({
      ...validManaged, managedAssistedSetup:{
        ...validManaged.managedAssistedSetup,[key]:validManaged.managedAssistedSetup[key as "trialStartedAt"|"trialEndsAt"].replace(/Z$/,offset)
      }
    })));
  for(const bad of invalidZoneMetadata){
    assert.equal((await managedTrial(bad)).m,null);
  }
  // Equivalent timestamps in a valid non-UTC timezone still work.
  const shifted=(value:string)=>new Date(Date.parse(value)-3*3600000).toISOString().replace(/Z$/,"-03:00");
  assert.equal((await managedTrial({...validManaged,managedAssistedSetup:{
    ...validManaged.managedAssistedSetup,trialStartedAt:shifted(trialStart),trialEndsAt:shifted(trialEnd)
  }})).m,true);
  assert.equal((await managedTrial(validManaged,"suspended")).m,null);
  assert.equal((await managedTrial({...validManaged,managedAssistedSetup:{...validManaged.managedAssistedSetup,trialEndsAt:"2026-99-99T00:00:00Z"}})).m,null);
  assert.equal((await managedTrial({...validManaged,managedAssistedSetup:{...validManaged.managedAssistedSetup,trialEndsAt:trialStart}})).m,null);
  await query("UPDATE billing_accounts SET metadata=$2::jsonb WHERE organization_id=$1",[a.id,JSON.stringify(validManaged)]);
  await admin();
  assert.deepEqual((await metrics(scope)).m,{trial:1,paidCustomers:null,contractedCameras:null});
  await db.exec("RESET ROLE;");
  await query("UPDATE billing_accounts SET metadata=$2::jsonb WHERE organization_id=$1",[a.id,JSON.stringify(invalidZoneMetadata[0])]);
  await admin();
  assert.deepEqual((await metrics(scope)).m,{trial:null,paidCustomers:null,contractedCameras:null});
  await db.exec("RESET ROLE;");
  const awaiting={...validManaged,managedAssistedSetup:{...validManaged.managedAssistedSetup,state:"awaiting_payment"}};
  assert.equal(managedAssistedSetupState(awaiting,"active"),"awaiting_payment");
  await query("UPDATE billing_accounts SET metadata=$2::jsonb WHERE organization_id=$1",[a.id,JSON.stringify(awaiting)]);
  await admin();
  assert.deepEqual((await metrics(scope)).m,{trial:0,paidCustomers:null,contractedCameras:null});
  await asUser(1);
  await assert.rejects(metrics(scope),{code:"42501"});
  await admin();
  await reserve(6);
  await asUser(6);
  const c=await newWorkspace(6,"c");
  await admin();
  assert.equal((await materialize()).processed,1);
  assert.equal((await review(c.id,code,code,"00000051")).ok,true);
  const claim=await one("select * from monitoria_claim_referral_outbox(5)");
  assert.equal(claim.organization_id,c.id);
  await query("select monitoria_finish_referral_outbox($1,$2,'hub_declined',null)",[c.id,claim.lease_id]);
  assert.equal((await one("select state from monitoria_referral_outbox where organization_id=$1",[c.id])).state,"review_required");
  assert.equal((await query("select * from monitoria_claim_referral_outbox(5)")).length,0);
  assert.equal((await review(b.id,"pending:outro-parceiro",code)).ok,false);
  assert.equal((await review(b.id,"pending:parceiro-b",code)).ok,true);
  assert.equal((await review(b.id,"pending:parceiro-b",code)).ok,false);
  assert.equal((await review(c.id,code,null)).ok,true);
  assert.equal((await one("select state from monitoria_referral_outbox where organization_id=$1",[c.id])).state,"dismissed");
  assert.equal((await one("select count(*)::int n from monitoria_referral_outbox_reviews")).n,4);
  const confirmed=await one("select * from monitoria_claim_referral_outbox(5)");
  assert.equal(confirmed.organization_id,b.id);
  assert.equal(confirmed.referral_reference,code);
  assert.equal((await one("select monitoria_finish_referral_outbox($1,$2,'delivered',$3) ok",[b.id,confirmed.lease_id,uid(93)])).ok,true);
  await db.exec("RESET ROLE;");
  await query("UPDATE billing_accounts SET metadata=$2::jsonb WHERE organization_id=$1",[a.id,JSON.stringify(invalidZoneMetadata[0])]);
  await query("INSERT INTO vip_contracts VALUES($1,'active',now()-interval '1 day',now()-interval '1 day',now()+interval '1 day',6)",[b.id]);
  await query("INSERT INTO trial_runs VALUES($1,'running',now()-interval '1 hour',now()+interval '1 hour')",[b.id]);
  await admin();
  const validScope=[{organization_id:b.id,referral_id:uid(93)}];
  assert.deepEqual((await metrics(validScope)).m,{trial:1,paidCustomers:1,contractedCameras:6});
  assert.deepEqual((await metrics([...scope,...validScope])).m,{trial:null,paidCustomers:null,contractedCameras:null});
  // Unknown aggregate coverage is intentional; the valid scope remains readable.
  assert.deepEqual((await metrics(validScope)).m,{trial:1,paidCustomers:1,contractedCameras:6});
  // A new reservation may use the same stable workspace ID after expiry;
  // history stays immutable and materialization only updates the active row.
  const stable=firstOnboardingWorkspaceId(uid(7));
  await reserve(7,"pending:expired");
  await db.exec("RESET ROLE;");
  await query("UPDATE monitoria_referral_intents SET reserved_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE organization_id=$1",[stable]);
  await admin();
  await query("UPDATE monitoria_referral_intents SET state='expired' WHERE organization_id=$1 AND state='reserved'",[stable]);
  await reserve(7,code);
  await assert.rejects(reserve(7,"b".repeat(24)),{code:"23505"});
  await asUser(7);
  await newWorkspace(7,"after-expiry");
  await admin();
  assert.equal((await materialize()).processed,1);
  assert.deepEqual((await query("SELECT state,referral_reference FROM monitoria_referral_intents WHERE organization_id=$1 ORDER BY reserved_at",[stable])),[
    {state:"expired",referral_reference:"pending:expired"},{state:"queued",referral_reference:code}
  ]);
  assert.equal((await one("SELECT count(*)::int n FROM monitoria_referral_outbox WHERE organization_id=$1",[stable])).n,1);
 } finally { await db.close(); }
});

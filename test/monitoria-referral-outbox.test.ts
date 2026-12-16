import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { isReferralReference } from "../src/partners/partner-gate";

test("unknown click is preserved for review but never accepted as a confirmed code",()=>{
 assert.equal(isReferralReference("a".repeat(24)),true);
 assert.equal(isReferralReference("pending:parceiro-a"),true);
 for (const x of ["pending:","pending:../foo","pending:abc?x=y","A".repeat(24),"random","pending:"+"a".repeat(65)]) assert.equal(isReferralReference(x),false);
});

test("transactional first workspace, original RLS, durable attempts and stale lease isolation",async()=>{
 const db=new PGlite();
 const uid=(n:number)=>"00000000-0000-0000-0000-"+n.toString().padStart(12,"0");
 const code="a".repeat(24);
 const query=async(sql:string,args:unknown[]=[])=>(await db.query(sql,args)).rows as Record<string,any>[];
 const one=async(sql:string,args:unknown[]=[])=>(await query(sql,args))[0];
 const asUser=async(n:number)=>{await db.exec("RESET ROLE; SET ROLE authenticated;");await query("select set_config('request.jwt.claim.sub',$1,false)",[uid(n)]);};
 const admin=async()=>db.exec("RESET ROLE; SET ROLE service_role;");
 const newWorkspace=(slug:string,reference=code,source="direct")=>one("select * from monitoria_create_referred_workspace('Empresa',$1,$2,$3)",[slug,reference,source]);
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
  CREATE TABLE public.organizations(id uuid primary key default gen_random_uuid(),name text not null,slug text unique not null,created_by uuid not null);
  CREATE TABLE public.organization_members(organization_id uuid references organizations(id),user_id uuid);
  CREATE TABLE public.existing_bootstrap_marker(organization_id uuid primary key references organizations(id));
  ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;
  CREATE POLICY organizations_insert_self ON organizations FOR INSERT TO authenticated WITH CHECK(created_by=auth.uid());
  CREATE POLICY organizations_select_member ON organizations FOR SELECT TO authenticated USING(created_by=auth.uid());
  CREATE POLICY members_select_self ON organization_members FOR SELECT TO authenticated USING(user_id=auth.uid());
  GRANT SELECT,INSERT ON organizations TO authenticated;
  GRANT SELECT ON organization_members TO authenticated;
  CREATE FUNCTION private.bootstrap_test() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
   BEGIN INSERT INTO public.organization_members VALUES(NEW.id,NEW.created_by);
   INSERT INTO public.existing_bootstrap_marker VALUES(NEW.id); RETURN NEW; END $$;
  CREATE TRIGGER organizations_bootstrap_defaults AFTER INSERT ON organizations FOR EACH ROW EXECUTE FUNCTION private.bootstrap_test();
  `);
  await db.exec(fs.readFileSync(new URL("../docs/operations/referrals/monitoria-outbox-candidate.sql",import.meta.url),"utf8"));
  for(let n=1;n<=7;n++) await query("insert into auth.users values($1,$2)",[uid(n),n===4?null:"2026-12-16T00:00:00Z"]);
  await db.exec("SET ROLE anon;");
  await assert.rejects(newWorkspace("anon"),{code:"42501"});
  await assert.rejects(query("select * from monitoria_referral_outbox"),{code:"42501"});
  await asUser(1);
  const a=await newWorkspace("a");
  assert.ok(a.id);
  await assert.rejects(query("select * from monitoria_referral_outbox"),{code:"42501"});
  await assert.rejects(query("select * from monitoria_claim_referral_outbox(5)"),{code:"42501"});
  await assert.rejects(query("select monitoria_review_referral_outbox($1,$2,$3,$4,$5)",[a.id,uid(1),code,code,"Teste de negação"]),{code:"42501"});
  await assert.rejects(newWorkspace("a-second"),{code:"42501"});
  await asUser(2);
  await assert.rejects(newWorkspace("a"),{code:"23505"}); // slug collision, atomic rollback
  const b=await newWorkspace("b","pending:parceiro-b","seller_invite");
  await asUser(3);
  const ordinary=await one("insert into organizations(name,slug,created_by) values('Normal','normal',$1) returning id",[uid(3)]);
  await assert.rejects(newWorkspace("normal-retro"),{code:"42501"});
  await asUser(4);
  await assert.rejects(newWorkspace("unverified"),{code:"42501"});
  await asUser(5);
  await assert.rejects(newWorkspace("bad","invalid_ref"),{code:"42501"});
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
  await asUser(6);
  const c=await newWorkspace("c");
  await admin();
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
 } finally { await db.close(); }
});

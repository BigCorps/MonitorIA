import test from "node:test";
import assert from "node:assert/strict";
import { parseReferralContact } from "../src/partners/referral-contact";
import { referralContactEnabled, referralSelfServiceEnabled } from "../src/partners/partner-gate";
const form=(email:string,phone:string,consent="yes")=>{const f=new FormData();f.set("email",email);f.set("phone",phone);f.set("consent",consent);return f;};
test("validates explicit authorization and normalizes contact details",()=>{
 assert.deepEqual(parseReferralContact(form("LEAD@Example.com","(11) 99999-9999")),{email:"lead@example.com",phone:"+5511999999999"});
 assert.equal(parseReferralContact(form("lead@example.com","+5511999999999","no")),null);
 assert.equal(parseReferralContact(form("not-an-email","11999999999")),null);
 assert.equal(parseReferralContact(form("lead@example.com","abc11999999999")),null);
 assert.equal(parseReferralContact(form("lead@example.com","123")),null);
});
test("new features are independent opt-in gates",()=>{
 const env={MONITORIA_REFERRALS_ENABLED:"true",MONITORIA_REFERRALS_WRITES_ENABLED:"true"};
 assert.equal(referralSelfServiceEnabled(env),false);
 assert.equal(referralContactEnabled(env),false);
 assert.equal(referralSelfServiceEnabled({...env,MONITORIA_REFERRALS_SELF_SERVICE_ENABLED:"true"}),true);
 assert.equal(referralContactEnabled({...env,MONITORIA_REFERRAL_CONTACT_ENABLED:"true"}),true);
 assert.equal(referralContactEnabled({MONITORIA_REFERRAL_CONTACT_ENABLED:"true"}),false);
});

import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
test("contact queue durable, tenant scoped, duplicate and role guarded",async()=>{
 const db=new PGlite();
 const uid=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
 const one=async(q:string,args:unknown[]=[])=> (await db.query(q,args)).rows[0] as Record<string,unknown>;
 try {
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE organizations(id uuid PRIMARY KEY); CREATE TABLE organization_members(organization_id uuid,user_id uuid,role text); GRANT SELECT ON organization_members TO service_role;");
  await db.exec(fs.readFileSync(new URL("../supabase/migrations/20261217023001_monitoria_referral_contacts.sql",import.meta.url),"utf8"));
  await db.query("INSERT INTO organizations VALUES($1),($2)",[uid(1),uid(2)]);
  await db.query("INSERT INTO organization_members VALUES($1,$2,'owner'),($3,$4,'viewer')",[uid(1),uid(10),uid(2),uid(20)]);
  const submit=(org:number,user:number,email:string,phone:string)=>one("SELECT monitoria_register_referral_contact($1,$2,'referrer@example.com','Empresa',$3,$4) id",[uid(org),uid(user),email,phone]);
  await db.exec("SET ROLE authenticated");
  await assert.rejects(submit(1,10,"lead@example.com","+5511999999999"),{code:"42501"});
  await db.exec("SET ROLE service_role");
  assert.equal((await submit(2,20,"lead@example.com","+5511999999999")).id,null);
  assert.equal((await submit(1,10,"referrer@example.com","+5511999999999")).id,null);
  const result=await submit(1,10,"LEAD@example.com","+5511999999999");
  assert.ok(result.id);
  assert.equal((await submit(1,10,"lead@example.com","+5511999999999")).id,result.id);
  assert.equal((await submit(1,10,"another@example.com","+5511999999999")).id,result.id);
  assert.equal((await one("SELECT count(*)::int n FROM monitoria_referral_contacts")).n,1);
  assert.equal((await one("SELECT email_status FROM monitoria_referral_contacts WHERE id=$1",[result.id])).email_status,"pending");
 } finally {await db.close();}
});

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

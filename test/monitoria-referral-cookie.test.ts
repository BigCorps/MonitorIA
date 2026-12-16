import assert from "node:assert/strict";
import test from "node:test";
import {referralCookiePolicy,referralHostAllowed,referralLandingTarget,partnerCookieLifetime,verifiedCnpjRoot} from "../src/partners/partner-gate";
import {sealReferralCookie,openReferralCookie} from "../src/partners/referral-cookie";
import {NextRequest,NextResponse} from "next/server";
const production={VERCEL_ENV:"production",MONITORIA_REFERRAL_COOKIE_SECRET:"fake-local-only-key-for-tests-0123456789"};
const preview={...production,VERCEL_ENV:"preview"};
test("secure parent-domain cookie can carry the referral both directions and expires in original lifetime",()=>{
 const policy=referralCookiePolicy(production);
 assert.equal(policy.options.domain,"monitoria.cam");
 assert.equal(policy.options.secure,true);
 assert.equal(policy.options.httpOnly,true);
 assert.equal(policy.options.sameSite,"lax");
 assert.equal(policy.options.path,"/");
 for(const host of ["monitoria.cam","vip.monitoria.cam"]) assert.equal(referralHostAllowed(host,production),true);
 for(const host of ["evil.monitoria.cam","monitoria.cam.evil.test","evil.test"]) assert.equal(referralHostAllowed(host,production),false);
 for(const host of ["monitoria.cam","vip.monitoria.cam"]) {
  const response=NextResponse.redirect(referralLandingTarget(new URL("https://"+host+"/p/parceiro?utm_source=indicacao&next=https://evil.test&token=secret"),production));
  assert.equal(response.headers.get("location"),"https://monitoria.cam/?utm_source=indicacao");
  const issued=1000;
  const value=sealReferralCookie("a".repeat(24),issued,production)!;
  response.cookies.set(policy.name,value,{...policy.options,maxAge:partnerCookieLifetime});
  const raw=response.headers.get("set-cookie")!;
  assert.match(raw,/Domain=monitoria.cam/i);
  assert.match(raw,/Secure/i);
  assert.match(raw,/HttpOnly/i);
  // Simulated browser domain matching, followed by Next's actual cookie parser.
  const other=host==="monitoria.cam"?"vip.monitoria.cam":"monitoria.cam";
  assert.ok(other===policy.options.domain || other.endsWith("."+policy.options.domain));
  const received=new NextRequest("https://"+other+"/signup",{headers:{cookie:raw.split(";")[0]}});
  assert.equal(openReferralCookie(received.cookies.get(policy.name)?.value,production,issued+10)?.reference,"a".repeat(24));
  response.cookies.set(policy.name,"",{...policy.options,maxAge:0});
  assert.match(response.headers.get("set-cookie")!,/Domain=monitoria.cam/i);
  assert.match(response.headers.get("set-cookie")!,/Max-Age=0/i);
 }
 assert.equal(referralCookiePolicy(preview).options.domain,undefined);
 assert.notEqual(referralCookiePolicy(preview).name,policy.name);
 const signed=sealReferralCookie("pending:parceiro-a",1000,production)!;
 assert.equal(openReferralCookie(signed,preview,1001),null);
 assert.equal(openReferralCookie(signed,production,1000+partnerCookieLifetime),null);
 assert.equal(openReferralCookie(signed,production,999),null);
 assert.equal(openReferralCookie(signed.slice(0,-4)+"AAAA",production,1001),null);
 assert.equal(openReferralCookie("a".repeat(24),production,1001),null);
 assert.equal(sealReferralCookie("a".repeat(24),1000,{}),null);
});
test("business identity checks reject malformed and invalid CNPJ, retaining only its root",()=>{
 assert.equal(verifiedCnpjRoot("12.345.678/0001-95"),"12345678");
 assert.equal(verifiedCnpjRoot("12.345.678/0001-96"),null);
 assert.equal(verifiedCnpjRoot("00.000.000/0000-00"),null);
 assert.equal(verifiedCnpjRoot("12345678"),null);
});

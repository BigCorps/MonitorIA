import { createHmac, timingSafeEqual } from "node:crypto";
import { isReferralReference, partnerCookieLifetime, type PartnerEnvironment } from "./partner-gate";
type SignedReferral = {reference:string;issuedAt:number};

function secret(env: PartnerEnvironment) {
  const key=env.MONITORIA_REFERRAL_COOKIE_SECRET;
  return key && key.length>=32 ? key : null;
}
function signature(payload:string,key:string,env:PartnerEnvironment) {
  return createHmac("sha256",key).update((env.VERCEL_ENV==="production"?"production":"isolated")+":"+payload).digest();
}
export function sealReferralCookie(reference:string,issuedAt:number,env:PartnerEnvironment=process.env) {
  const key=secret(env);
  if (!key || !isReferralReference(reference) || !Number.isSafeInteger(issuedAt)) return null;
  const payload=Buffer.from(JSON.stringify({reference,issuedAt})).toString("base64url");
  return payload+"."+signature(payload,key,env).toString("base64url");
}
export function openReferralCookie(value:string|undefined,env:PartnerEnvironment=process.env,now=Math.floor(Date.now()/1000)):SignedReferral|null {
  const key=secret(env);
  if (!key || !value || value.length>512 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const [payload,mac]=value.split(".");
    const supplied=Buffer.from(mac,"base64url"), expected=signature(payload,key,env);
    if(supplied.length!==expected.length || !timingSafeEqual(supplied,expected)) return null;
    const parsed:unknown=JSON.parse(Buffer.from(payload,"base64url").toString("utf8"));
    if(!parsed || typeof parsed!=="object" || !("reference" in parsed) || !("issuedAt" in parsed)) return null;
    const {reference,issuedAt}=parsed;
    if(typeof reference!=="string" || !isReferralReference(reference) || typeof issuedAt!=="number" || !Number.isSafeInteger(issuedAt)
      || issuedAt>now || now-issuedAt>=partnerCookieLifetime) return null;
    return {reference,issuedAt};
  } catch{return null;}
}

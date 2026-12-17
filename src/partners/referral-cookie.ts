import { createHmac, timingSafeEqual } from "node:crypto";
import { isReferralReference, partnerCookieLifetime, referralCookiePolicy, type PartnerEnvironment } from "./partner-gate";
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

/** Next's parsed Cookie store collapses duplicate names. Inspect the original
 * header instead. A malformed or ambiguous value must never be attributed. */
export function referralCookieFromHeader(header: string|null, name: string): string|undefined {
  if (!header || header.length>16384 || header.includes(",")) return undefined;
  const matches=header.split(";").flatMap(part=>{
    const eq=part.indexOf("=");
    if(eq<0) return part.trim()===name ? [""] : [];
    return part.slice(0,eq).trim()===name ? [part.slice(eq+1).trim()] : [];
  });
  return matches.length===1 && matches[0] ? matches[0] : undefined;
}
export function ambiguousReferralCookie(header: string|null,name:string):boolean {
  return !!header && (header.length>16384 || header.includes(",") || header.split(";").filter(part=>part.split("=",1)[0].trim()===name).length>1);
}

/** A denial-only internal marker: set from the original header before any
 * session refresh serializes Next's lossy Cookie map. Never trust a marker
 * supplied by the browser; it cannot authorize or choose a referral. */
export const referralAmbiguityHeader="x-monitoria-referral-cookie-ambiguous";
export function protectReferralCookieHeader(headers:Headers,env:PartnerEnvironment=process.env) {
  const ambiguous=ambiguousReferralCookie(headers.get("cookie"),referralCookiePolicy(env).name);
  headers.delete(referralAmbiguityHeader);
  if(ambiguous) headers.set(referralAmbiguityHeader,"1");
}
export function ambiguousReferralRequest(headers:Pick<Headers,"get">,name:string):boolean {
  return headers.get(referralAmbiguityHeader)==="1" || ambiguousReferralCookie(headers.get("cookie"),name);
}
export function referralCookieFromRequest(headers:Pick<Headers,"get">,name:string):string|undefined {
  return ambiguousReferralRequest(headers,name) ? undefined : referralCookieFromHeader(headers.get("cookie"),name);
}

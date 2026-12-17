/** Independent rollout; never depends on the commercial preview, camera plan, or VIP. */
export type PartnerEnvironment = Record<string, string | undefined>;
export const productionHubHost = "qyonozbroekuqlotqcbm.supabase.co";
export const partnerCookie = "monitoria_partner_v3";
export const productionPartnerCookie = "__Secure-monitoria_partner_v3";
export const partnerCookieLifetime = 30 * 86400;
export function referralCookiePolicy(env: PartnerEnvironment = process.env) {
  const production = env.VERCEL_ENV === "production";
  return {
    name: production ? productionPartnerCookie : partnerCookie,
    options: {httpOnly:true, secure:production || env.VERCEL_ENV === "preview",
      sameSite:"lax" as const,path:"/",...(production ? {domain:"monitoria.cam"} : {})},
  };
}
export function referralHostAllowed(host: string, env: PartnerEnvironment = process.env) {
  return env.VERCEL_ENV !== "production" || host === "monitoria.cam" || host === "vip.monitoria.cam";
}
export function referralLandingTarget(incoming: URL, env: PartnerEnvironment = process.env) {
  const target = new URL("/",env.VERCEL_ENV === "production" ? "https://monitoria.cam" : incoming.origin);
  for (const key of ["utm_source","utm_medium","utm_campaign","utm_term","utm_content","utm_id","gclid","fbclid","msclkid"]) {
    const value=incoming.searchParams.get(key);
    if (value && value.length<=512 && !/[\x00-\x1f\x7f]/.test(value)) target.searchParams.set(key,value);
  }
  return target;
}
export const partnerSlugPattern = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const partnerCodePattern = /^[a-f0-9]{24}$/;
export function isReferralReference(value: string) {
  return partnerCodePattern.test(value) || (value.startsWith("pending:") && partnerSlugPattern.test(value.slice(8)));
}

export function referralsEnabled(env: PartnerEnvironment = process.env) {
  return env.MONITORIA_REFERRALS_ENABLED === "true";
}
export function referralWritesEnabled(env: PartnerEnvironment = process.env) {
  return referralsEnabled(env) && env.MONITORIA_REFERRALS_WRITES_ENABLED === "true";
}
export function referralAttributionEnabled(env: PartnerEnvironment = process.env) {
  return referralWritesEnabled(env) && env.MONITORIA_REFERRALS_ATTRIBUTION_ENABLED === "true"
    && (env.MONITORIA_REFERRAL_COOKIE_SECRET?.length??0)>=32;
}
export function referralRoleAllowed(role: string | undefined) {
  return role === "owner" || role === "admin";
}
export function validatePartnerHubOrigin(origin: string, env: PartnerEnvironment = process.env) {
  const u = new URL(origin);
  if (u.protocol !== "https:" || !/^[a-z0-9]+\.supabase\.co$/.test(u.hostname) ||
    u.username || u.password || u.port || u.pathname !== "/" || u.search || u.hash) {
    throw new Error("partner_hub_origin");
  }
  // A preview must never use the production partner database; the live app must
  // use exactly the canonical hub. Local tests use only synthetic databases.
  const production = env.VERCEL_ENV === "production";
  if (production !== (u.hostname === productionHubHost)) throw new Error("partner_hub_environment");
  return u.origin;
}
export function parseNegotiatedPercent(input: string) {
  if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(input)) return null;
  const rate = Math.round(Number(input) * 100);
  return rate >= 500 && rate <= 4000 ? rate : null;
}

/** Formatting/check-digit screening only; a human must independently verify ownership. */
export function verifiedCnpjRoot(input:string) {
  const value=input.trim().toUpperCase().replace(/[.\/ -]/g,"");
  if(!/^[0-9A-Z]{12}[0-9]{2}$/.test(value) || /^([0-9])\1{13}$/.test(value)) return null;
  const check=(chars:string,weights:number[])=>{
    const sum=[...chars].reduce((n,c,i)=>n+(c.charCodeAt(0)-48)*weights[i],0);
    const rem=sum%11;
    return String(rem<2?0:11-rem);
  };
  if(check(value.slice(0,12),[5,4,3,2,9,8,7,6,5,4,3,2])!==value[12] ||
     check(value.slice(0,13),[6,5,4,3,2,9,8,7,6,5,4,3,2])!==value[13])return null;
  return value.slice(0,8);
}

export function referralSelfServiceEnabled(env: PartnerEnvironment = process.env) {
  return referralWritesEnabled(env) && env.MONITORIA_REFERRALS_SELF_SERVICE_ENABLED === "true";
}
export function referralContactEnabled(env: PartnerEnvironment = process.env) {
  return referralWritesEnabled(env) && env.MONITORIA_REFERRAL_CONTACT_ENABLED === "true";
}

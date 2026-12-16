/** Independent rollout; never depends on the commercial preview, camera plan, or VIP. */
export type PartnerEnvironment = Record<string, string | undefined>;
export const productionHubHost = "qyonozbroekuqlotqcbm.supabase.co";
export const partnerCookie = "monitoria_partner";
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
  return referralWritesEnabled(env) && env.MONITORIA_REFERRALS_ATTRIBUTION_ENABLED === "true";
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

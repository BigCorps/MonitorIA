import "server-only";
import { referralsEnabled, referralWritesEnabled, validatePartnerHubOrigin, referralRoleAllowed, referralSelfServiceEnabled } from "./partner-gate";

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { partnerSnapshot, partnerApplication, adminMembership } from "./partner-contract";
import { getAuthenticatedUser, type AuthenticatedUser } from "@/src/lib/auth";
import { createClient as sessionClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { isInternalOperatorEmail } from "@/src/lib/internal-operator";

export function partnerHub() {
  if (!referralsEnabled()) return null;
  const origin = process.env.MONITORIA_PARTNER_HUB_URL;
  const key = process.env.MONITORIA_PARTNER_HUB_SERVER_KEY;
  if (!origin || !key) return null;
  const url = validatePartnerHubOrigin(origin);
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

}

export async function partnerDashboard(account: AuthenticatedUser, organizationId: string) {
  const hub = partnerHub();
  if (!hub) throw new Error("partner_hub_unconfigured");
  const { data, error } = await hub.rpc("monitoria_partner_dashboard", { p_monitoria_user: account.id, p_organization: organizationId }).abortSignal(AbortSignal.timeout(4000));
  if (error) throw new Error("partner_dashboard_unavailable");
  if(data===null) return null;
  const snapshot=partnerSnapshot.parse(data);
  // Never use legacy unsourced rollups or expose local customer UUIDs. If either
  // database is unavailable, leave only these figures unavailable.
  const unavailable={...snapshot,trial:null,paidCustomers:null,contractedCameras:null};
  try {
    const scope=await hub.rpc("monitoria_partner_metric_scope",{p_monitoria_user:account.id,p_organization:organizationId}).abortSignal(AbortSignal.timeout(4000));
    if(scope.error) return unavailable;
    const parsed=z.array(z.object({organization_id:z.string().uuid(),referral_id:z.string().uuid()})).max(500).safeParse(scope.data);
    if(!parsed.success || parsed.data.length!==snapshot.referred) return unavailable;
    const metrics=await createAdminClient().rpc("monitoria_referral_business_metrics",{p_scope:parsed.data}).abortSignal(AbortSignal.timeout(4000));
    if(metrics.error || metrics.data===null) return unavailable;
    const value=z.object({trial:z.number().int().nonnegative().safe().nullable(),paidCustomers:z.number().int().nonnegative().safe().nullable(),contractedCameras:z.number().int().nonnegative().safe().nullable()}).parse(metrics.data);
    return {...snapshot,...value};
  } catch { return unavailable; }
}

export async function getPartnerOwner() {
  const id = z.string().uuid().safeParse(process.env.MONITORIA_PARTNER_OWNER_ID);
  if (!referralsEnabled() || !id.success) return null;
  const user = await getAuthenticatedUser();
  if (user?.id !== id.data || !isInternalOperatorEmail(user.email)) return null;
  const db = await sessionClient();
  const [{ data, error }, verified] = await Promise.all([db.auth.getClaims(), db.auth.getUser()]);
  return !error && data?.claims?.aal === "aal2" && !verified.error &&
    verified.data.user?.id === user.id && verified.data.user.email_confirmed_at &&
    isInternalOperatorEmail(verified.data.user.email) ? user : null;
}

/** Current account + selected organization, never an id supplied by the browser. */
export async function getReferralApplicant() {
  if (!referralWritesEnabled()) return null;
  const account = await getAuthenticatedUser();
  if (!account) return null;
  const [verified, organization] = await Promise.all([
    (await sessionClient()).auth.getUser(), getCurrentOrganization(account.id),
  ]);
  const user = verified.data.user;
  if (verified.error || user?.id !== account.id || !user.email_confirmed_at || !user.email || user.email.length > 254 ||
    !organization || !referralRoleAllowed(organization.role)) return null;
  return { accountId: user.id, email: user.email, organizationId: organization.id, organizationName: organization.name };
}

export async function getPartnerApplication(userId: string, organizationId: string) {
  const hub = partnerHub();
  if (!hub) throw new Error("partner_hub_unconfigured");
  const { data, error } = await hub.from("monitoria_partner_applications")
    .select("monitoria_user,organization_id,organization_name,email,status,requested_at")
    .eq("monitoria_user", userId).eq("organization_id",organizationId).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
  if (error) throw new Error("partner_application_unavailable");
  return data === null ? null : partnerApplication.parse(data);
}

export async function listPartnerApplications() {
  if (!await getPartnerOwner()) throw new Error("partner_admin_forbidden");
  const hub = partnerHub();
  if (!hub) throw new Error("partner_hub_unconfigured");
  const { data, error } = await hub.from("monitoria_partner_applications")
    .select("monitoria_user,organization_id,organization_name,email,status,requested_at")
    .eq("status", "pending").order("requested_at", { ascending: true }).limit(200)
    .abortSignal(AbortSignal.timeout(4000));
  if (error) throw new Error("partner_application_unavailable");
  return z.array(partnerApplication).max(200).parse(data);
}

/** Confirm the applicant still controls the organization before linking. */
export async function validatePartnerApplicant(userId: string, organizationId: string) {
  const request = await getPartnerApplication(userId,organizationId);
  if (!request || request.status !== "pending") return null;
  const admin = createAdminClient();
  const [{ data, error }, membership] = await Promise.all([
    admin.auth.admin.getUserById(userId),
    admin.from("organization_members").select("role").eq("user_id", userId)
      .eq("organization_id", request.organization_id).maybeSingle(),
  ]);
  if (error || membership.error || !data.user?.email_confirmed_at ||
    data.user.email?.toLowerCase() !== request.email.toLowerCase() ||
    !referralRoleAllowed(membership.data?.role)) return null;
  return request;
}

export async function listPartnerMemberships() {
  if (!await getPartnerOwner()) throw new Error("partner_admin_forbidden");
  const hub = partnerHub();
  if (!hub) throw new Error("partner_hub_unconfigured");
  const { data, error } = await hub.rpc("monitoria_partner_admin_list").abortSignal(AbortSignal.timeout(4000));
  if (error) throw new Error("partner_admin_unavailable");
  return z.array(adminMembership).max(200).parse(data);
}


export async function ensureCustomerPartner(expectedUser: string, expectedOrg: string) {
  if (!referralSelfServiceEnabled()) return false;
  const applicant = await getReferralApplicant();
  if (!applicant || applicant.accountId !== expectedUser || applicant.organizationId !== expectedOrg) return false;
  const hub = partnerHub();
  if (!hub) return false;
  const result = await hub.rpc("monitoria_enroll_customer_partner", {
    p_user: applicant.accountId, p_org: applicant.organizationId, p_name: applicant.organizationName, p_email: applicant.email
  }).abortSignal(AbortSignal.timeout(4000));
  return !result.error && result.data === true;
}
export async function customerPartnerProgress(userId: string, organizationId: string) {
  if (!referralSelfServiceEnabled()) return null;
  const hub = partnerHub();
  if (!hub) return null;
  const { data, error } = await hub.rpc("monitoria_customer_partner_progress", {
    p_user: userId, p_org: organizationId
  }).abortSignal(AbortSignal.timeout(4000));
  if (error || data === null) return null;
  return z.object({ converted:z.number().int().nonnegative(), nextBasisPoints:z.union([z.literal(500),z.literal(1000),z.literal(1500),z.literal(2000)]) }).parse(data);
}

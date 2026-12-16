import "server-only";
import { referralsEnabled, referralWritesEnabled, referralAttributionEnabled, partnerCookie, partnerCodePattern, validatePartnerHubOrigin, referralRoleAllowed } from "./partner-gate";

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { partnerSnapshot, partnerApplication, adminMembership } from "./partner-contract";
import { cookies } from "next/headers";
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

export async function partnerDashboard(account: AuthenticatedUser) {
  const hub = partnerHub();
  if (!hub) throw new Error("partner_hub_unconfigured");
  const { data, error } = await hub.rpc("monitoria_partner_dashboard", { p_monitoria_user: account.id }).abortSignal(AbortSignal.timeout(4000));
  if (error) throw new Error("partner_dashboard_unavailable");
  return data === null ? null : partnerSnapshot.parse(data);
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

/** Consume first-touch only on creation of a new MonitorIA workspace. */
export async function captureNewWorkspaceReferral(organizationId: string, ownerId: string) {
  if (!referralAttributionEnabled()) return;
  try {
    const jar = await cookies();
    const code = jar.get(partnerCookie)?.value;
    if (!code || !partnerCodePattern.test(code)) return;
    const { data: verified, error: verificationError } = await (await sessionClient()).auth.getUser();
    if (verificationError || verified.user?.id !== ownerId || !verified.user.email_confirmed_at) return;
    const hub = partnerHub();
    if (!hub) return;
    const { data, error } = await hub.rpc("monitoria_capture_partner_referral", {
      p_code: code, p_organization: organizationId, p_owner: ownerId,
    }).abortSignal(AbortSignal.timeout(2500));
    if (error) throw error;
    if (data) jar.delete(partnerCookie);
  } catch {
    console.info(JSON.stringify({ code: "partner_workspace_attribution_unavailable" }));
  }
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

export async function getPartnerApplication(userId: string) {
  const hub = partnerHub();
  if (!hub) throw new Error("partner_hub_unconfigured");
  const { data, error } = await hub.from("monitoria_partner_applications")
    .select("monitoria_user,organization_id,organization_name,email,status,requested_at")
    .eq("monitoria_user", userId).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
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
export async function validatePartnerApplicant(userId: string) {
  const request = await getPartnerApplication(userId);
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


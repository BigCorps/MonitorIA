import "server-only";
import { partnerPreviewEnabled, partnerPreviewWritesEnabled } from "@/src/billing/commercial-preview-gates";

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { cookies } from "next/headers";
import { getAuthenticatedUser, type AuthenticatedUser } from "@/src/lib/auth";
import { createClient as sessionClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const negotiatedRate = z.number().int().min(500).max(4000);
const paymentStage = z.enum(["pending", "available", "paid", "reversed"]);
const positiveOrZero = z.coerce.number().int().nonnegative();
const safeDate = z.string().datetime({ offset: true });

export const partnerSnapshot = z.object({
  status: z.literal("active"),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
  commissionBasisPoints: negotiatedRate.nullable(),
  referred: positiveOrZero,
  trial: positiveOrZero.nullable(),
  paidCustomers: positiveOrZero.nullable(),
  contractedCameras: positiveOrZero.nullable(),
  balances: z.object({ pending: positiveOrZero, available: positiveOrZero, paid: positiveOrZero, refundDebits: positiveOrZero }),
  payments: z.array(z.object({
    type: z.enum(["recurring", "guided_installation"]),
    amountCents: positiveOrZero, refundDebitCents: positiveOrZero, status: paymentStage, receivedAt: safeDate,
  })).max(50),
  agreements: z.array(z.object({ agreedAt: safeDate, effectiveAt: safeDate, basisPoints: negotiatedRate })).max(20),
});

export function partnerHub() {
  const origin = process.env.MONITORIA_PARTNER_HUB_URL;
  const key = process.env.MONITORIA_PARTNER_HUB_SERVER_KEY;
  if (!origin || !key) return null;
  const url = new URL(origin);
  if (url.protocol !== "https:" || !/^[a-z0-9]+\.supabase\.co$/.test(url.hostname) || url.username || url.password ||
    url.port || url.pathname !== "/" || url.search || url.hash) throw new Error("partner_hub_origin");
  return createClient(url.origin, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function partnerDashboard(account: AuthenticatedUser) {
  const hub = partnerHub();
  if (!hub) throw new Error("partner_hub_unconfigured");
  const { data, error } = await hub.rpc("monitoria_partner_dashboard", { p_monitoria_user: account.id });
  if (error) throw new Error("partner_dashboard_unavailable");
  return data === null ? null : partnerSnapshot.parse(data);
}

export async function getPartnerOwner() {
  const id = z.string().uuid().safeParse(process.env.MONITORIA_PARTNER_OWNER_ID);
  if (!partnerPreviewEnabled() || !id.success) return null;
  const user = await getAuthenticatedUser();
  if (user?.id !== id.data) return null;
  const db = await sessionClient();
  const { data, error } = await db.auth.getClaims();
  return !error && data?.claims?.aal === "aal2" ? user : null;
}

/** Consume first-touch only on creation of a new MonitorIA workspace. */
export async function captureNewWorkspaceReferral(organizationId: string, ownerId: string) {
  if (!partnerPreviewWritesEnabled()) return;
  const jar = await cookies();
  const code = jar.get("monitoria_partner")?.value;
  if (!code || !/^[a-f0-9]{24}$/.test(code)) return;
  try {
    const hub = partnerHub();
    if (!hub) return;
    const { data, error } = await hub.rpc("monitoria_capture_partner_referral", {
      p_code: code, p_organization: organizationId, p_owner: ownerId,
    }).abortSignal(AbortSignal.timeout(2500));
    if (error) throw error;
    if (data) jar.delete("monitoria_partner");
  } catch {
    console.info(JSON.stringify({ code: "partner_workspace_attribution_unavailable" }));
  }
}


/** Initial rollout: shared dashboard, VIP project only; no organization allowlist. */
export async function partnerPreviewForOrganization(organizationId: string | undefined) {
  if (!partnerPreviewEnabled() || !organizationId) return false;
  const { count, error } = await createAdminClient().from("vip_projects")
    .select("id", { count: "exact", head: true }).eq("organization_id", organizationId).eq("status", "active");
  return !error && (count ?? 0) > 0;
}

const adminMembership = z.object({
  membershipId: z.string().uuid(),
  companyName: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
  linkedUser: z.string().uuid().nullable(),
  currentRate: negotiatedRate.nullable(),
});

export async function listPartnerMemberships() {
  if (!await getPartnerOwner()) throw new Error("partner_admin_forbidden");
  const hub = partnerHub();
  if (!hub) throw new Error("partner_hub_unconfigured");
  const { data, error } = await hub.rpc("monitoria_partner_admin_list");
  if (error) throw new Error("partner_admin_unavailable");
  return z.array(adminMembership).max(200).parse(data);
}

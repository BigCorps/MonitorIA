import "server-only";
import { createAdminClient } from "@/src/lib/supabase/admin";

type VerifiedAccount = {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
};

/** Only the authenticated, email-verified owner can associate a lead with a new company.
 * Never trust contact details in user_metadata or an unverified form input for CRM attribution.
 * Failure is nonblocking for onboarding/payment; unmatched sales remain unattributed.
 */
export async function linkVerifiedMarketingLead(organizationId: string, account: VerifiedAccount) {
  const email = account.email?.trim().toLowerCase();
  if (!email || !account.email_confirmed_at) return { linked: false, reason: "unverified" };
  if (process.env.VERCEL_ENV !== "production" && process.env.VERCEL_ENV !== "preview")
    return { linked: false, reason: "not_deployed" };
  try {
    const admin = createAdminClient();
    const { data: org, error: orgError } = await admin.from("organizations")
      .select("created_by").eq("id", organizationId).maybeSingle();
    if (orgError || org?.created_by !== account.id) return { linked: false, reason: "not_owner" };
    const threshold = new Date(Date.now() - 90 * 86400_000).toISOString();
    const { data: standard } = await admin.from("marketing_lead_qualifications")
      .select("id,measurement_consent,created_at")
      .eq("lead_email", email).gte("created_at", threshold)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    const { data: vip } = await admin.from("vip_lead_requests")
      .select("id,created_at,acquisition")
      .ilike("lead_email", email).gte("created_at", threshold)
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    const useVip = Boolean(vip && (!standard || Date.parse(vip.created_at)>Date.parse(standard.created_at)));
    if (!standard && !vip) return { linked: false, reason: "no_matching_lead" };
    const row = useVip ? {
      organization_id: organizationId, source: "vip", vip_lead_id: vip!.id,
      measurement_consent: vip?.acquisition?.measurementConsent === true,
    } : {
      organization_id: organizationId, source: "standard", lead_id: standard!.id,
      measurement_consent: standard?.measurement_consent === true,
    };
    const { error } = await admin.from("marketing_attribution_links").upsert(row,
      { onConflict: "organization_id", ignoreDuplicates: true });
    if (error) { console.error("marketing_attribution_link_error", error.code); return {linked:false,reason:"db_unavailable"}; }
    return { linked: true, reason: "verified_lead_match" };
  } catch { return { linked: false, reason: "not_ready" }; }
}

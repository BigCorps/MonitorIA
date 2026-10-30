import "server-only";
import { cookies } from "next/headers";
import { createAdminClient } from "@/src/lib/supabase/admin";

/**
 * Atribuição somente após autenticação, e-mail verificado e posse do
 * identificador de sessão emitido quando o lead foi efetivamente gravado.
 * Nunca faz ligação definitiva apenas por coincidência de e-mail.
 */
export async function linkVerifiedQualification(
  user: { id: string; email?: string | null },
  organizationId: string,
) {
  try {
    const cookieStore = await cookies();
    const sessionId = cookieStore.get("monitoria_qualification_session")?.value;
    if (!sessionId || !/^[0-9a-f-]{36}$/i.test(sessionId) || !user.email) return false;
    const admin = createAdminClient();
    const { data: auth, error: authError } = await admin.auth.admin.getUserById(user.id);
    if (authError || !auth?.user?.email_confirmed_at || !auth.user.email) return false;
    const verifiedEmail = auth.user.email.trim().toLowerCase();
    if (verifiedEmail !== user.email.trim().toLowerCase()) return false;
    const { data: lead, error: leadError } = await admin
      .from("marketing_lead_qualifications")
      .select("id,lead_email,measurement_consent,utm_source,utm_medium,utm_campaign,utm_content,referrer")
      .eq("landing_session_id", sessionId)
      .eq("lead_email", verifiedEmail)
      .order("created_at", { ascending: false })
      .limit(1).maybeSingle();
    if (leadError || !lead) return false;
    const { error: linkError } = await admin.from("marketing_commercial_links")
      .upsert({
        lead_source: "qualification",
        lead_id: lead.id,
        organization_id: organizationId,
        link_method: "verified_onboarding",
        measurement_consent: lead.measurement_consent === true,
        source_attribution: {
          utm_source: lead.utm_source, utm_medium: lead.utm_medium,
          utm_campaign: lead.utm_campaign, utm_content: lead.utm_content,
          referrer: lead.referrer,
        },
      }, { onConflict: "lead_source,lead_id", ignoreDuplicates: true });
    if (linkError) {
      console.error("marketing_verified_attribution", linkError.code);
      return false;
    }
    return true;
  } catch (error) {
    console.error("marketing_verified_attribution", error instanceof Error ? error.name : "unknown");
    return false;
  }
}

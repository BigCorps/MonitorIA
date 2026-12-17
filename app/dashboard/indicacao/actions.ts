"use server";

import { after } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { deliverReferralContactAlert } from "@/src/partners/referral-contact-notification";
import { parseReferralContact } from "@/src/partners/referral-contact";
import { notFound, redirect } from "next/navigation";
import { getReferralApplicant, partnerHub } from "@/src/partners/monitoria-partner";
import { referralWritesEnabled, referralContactEnabled } from "@/src/partners/partner-gate";

export async function requestPartnerApplication() {
  if (!referralWritesEnabled()) notFound();
  const applicant = await getReferralApplicant();
  if (!applicant) notFound();
  let accepted = false;
  try {
    const hub = partnerHub();
    if (hub) {
      const { data, error } = await hub.rpc("monitoria_request_partner_application", {
        p_monitoria_user: applicant.accountId, p_organization: applicant.organizationId,
        p_organization_name: applicant.organizationName, p_email: applicant.email,
      }).abortSignal(AbortSignal.timeout(4000));
      accepted = !error && data === true;
    }
  } catch { /* No details or credentials in client-facing messages. */ }
  redirect(accepted ? "/dashboard/indicacao" : "/dashboard/indicacao?erro=solicitacao");
}

export async function submitReferralContact(form: FormData) {
  if (!referralContactEnabled()) notFound();
  const applicant = await getReferralApplicant();
  const input = parseReferralContact(form);
  // Reject a stale form from another workspace, even under the same login.
  if (!applicant || !input || form.get("organization") !== applicant.organizationId ||
      form.get("account") !== applicant.accountId || input.email === applicant.email.toLowerCase()) {
    redirect("/dashboard/indicacao?erro=contato");
  }
  let id: string | null = null;
  try {
    const { data, error } = await createAdminClient().rpc("monitoria_register_referral_contact", {
      p_org: applicant.organizationId, p_user: applicant.accountId, p_referrer_email: applicant.email,
      p_org_name: applicant.organizationName, p_email: input.email, p_phone: input.phone
    }).abortSignal(AbortSignal.timeout(4000));
    if (!error && typeof data === "string") id = data;
  } catch { /* request remains retryable */ }
  if (!id) redirect("/dashboard/indicacao?erro=contato");
  const requestId = id;
  after(async () => { await deliverReferralContactAlert(requestId).catch(() => console.error("[referrals] delivery deferred")); });
  redirect("/dashboard/indicacao?contato=1");
}

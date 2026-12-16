"use server";

import { notFound, redirect } from "next/navigation";
import { getReferralApplicant, partnerHub } from "@/src/partners/monitoria-partner";
import { referralWritesEnabled } from "@/src/partners/partner-gate";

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

"use server";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getPartnerOwner, partnerHub, validatePartnerApplicant } from "@/src/partners/monitoria-partner";
import { parseNegotiatedPercent, referralWritesEnabled } from "@/src/partners/partner-gate";

const adminPath = "/dashboard/admin/indicacoes";
async function requirePartnerAdmin() {
  if (!referralWritesEnabled()) notFound();
  const owner = await getPartnerOwner();
  if (!owner) notFound();
  const hub = partnerHub();
  if (!hub) redirect(adminPath + "?erro=gravacao");
  return { owner, hub };
}
export async function linkPartnerAccount(form: FormData) {
  const { owner, hub } = await requirePartnerAdmin();
  const membership = z.string().uuid().safeParse(form.get("membership"));
  const account = z.string().uuid().safeParse(form.get("account"));
  if (!membership.success || !account.success) redirect(adminPath + "?erro=campos");
  let ok = false;
  try {
    const applicant = await validatePartnerApplicant(account.data);
    if (applicant) {
      const { data, error } = await hub.rpc("monitoria_approve_partner_principal", {
        p_membership: membership.data, p_monitoria_user: applicant.monitoria_user, p_actor: owner.id,
      }).abortSignal(AbortSignal.timeout(4000));
      ok = !error && data === true;
    }
  } catch { /* fail closed */ }
  redirect(adminPath + (ok ? "?vinculado=1" : "?erro=vinculo"));
}
export async function saveCommissionAgreement(form: FormData) {
  const { owner, hub } = await requirePartnerAdmin();
  const rate = parseNegotiatedPercent(String(form.get("percent") ?? ""));
  const membership = z.string().uuid().safeParse(form.get("membership"));
  const date = String(form.get("startsAt") ?? "");
  const reason = z.string().trim().min(10).max(500).safeParse(form.get("reason"));
  if (rate === null || !membership.success || !reason.success || !/^\d{4}-\d{2}-\d{2}$/.test(date)) redirect(adminPath + "?erro=campos");
  let ok = false;
  try {
    const { error } = await hub.rpc("monitoria_set_partner_agreement", {
      p_membership: membership.data, p_actor: owner.id, p_basis_points: rate, p_starts_at: date, p_reason: reason.data,
    }).abortSignal(AbortSignal.timeout(4000));
    ok = !error;
  } catch { /* fail closed */ }
  redirect(adminPath + (ok ? "?salvo=1" : "?erro=gravacao"));
}
export async function declinePartnerApplication(form: FormData) {
  const { owner, hub } = await requirePartnerAdmin();
  const account = z.string().uuid().safeParse(form.get("account"));
  if (!account.success) redirect(adminPath + "?erro=campos");
  let ok = false;
  try {
    const { data, error } = await hub.rpc("monitoria_decline_partner_application", {
      p_monitoria_user: account.data, p_actor: owner.id,
    }).abortSignal(AbortSignal.timeout(4000));
    ok = !error && data === true;
  } catch { /* fail closed */ }
  redirect(adminPath + (ok ? "?recusado=1" : "?erro=gravacao"));
}

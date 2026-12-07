"use server";

import { partnerPreviewWritesEnabled } from "@/src/billing/commercial-preview-gates";


import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getPartnerOwner, negotiatedRate, partnerHub } from "@/src/partners/monitoria-partner";

export async function saveCommissionAgreement(form: FormData) {
  if (!partnerPreviewWritesEnabled()) notFound();
  const owner = await getPartnerOwner();
  const hub = partnerHub();
  if (!owner || !hub) notFound();
  const rawPercent = String(form.get("percent") ?? "");
  const rate = negotiatedRate.safeParse(/^\d{1,2}(?:\.\d{1,2})?$/.test(rawPercent) ? Math.round(Number(rawPercent) * 100) : NaN);
  const membership = z.string().uuid().safeParse(form.get("membership"));
  const date = String(form.get("startsAt") ?? "");
  const reason = z.string().trim().min(10).max(500).safeParse(form.get("reason"));
  if (!rate.success || !membership.success || !reason.success || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    redirect("/dashboard/indicacao/administrar?erro=campos");
  }
  const { error } = await hub.rpc("monitoria_set_partner_agreement", {
    p_membership: membership.data, p_actor: owner.id, p_basis_points: rate.data, p_starts_at: date, p_reason: reason.data,
  });
  redirect(error ? "/dashboard/indicacao/administrar?erro=gravacao" : "/dashboard/indicacao/administrar?salvo=1");
}

export async function linkPartnerAccount(form: FormData) {
  if (!partnerPreviewWritesEnabled()) notFound();
  const owner = await getPartnerOwner();
  const hub = partnerHub();
  if (!owner || !hub) notFound();
  const membership = z.string().uuid().safeParse(form.get("membership"));
  const account = z.string().uuid().safeParse(form.get("account"));
  const email = z.string().trim().email().safeParse(form.get("email"));
  if (!membership.success || !account.success || !email.success) redirect("/dashboard/indicacao/administrar?erro=campos");
  const { data, error } = await createAdminClient().auth.admin.getUserById(account.data);
  if (error || !data.user?.email_confirmed_at || data.user.email?.toLowerCase() !== email.data.toLowerCase()) {
    redirect("/dashboard/indicacao/administrar?erro=conta");
  }
  const result = await hub.rpc("monitoria_approve_partner_principal", {
    p_membership: membership.data, p_monitoria_user: account.data, p_actor: owner.id,
  });
  redirect(result.error || result.data !== true ? "/dashboard/indicacao/administrar?erro=vinculo" : "/dashboard/indicacao/administrar?vinculado=1");
}

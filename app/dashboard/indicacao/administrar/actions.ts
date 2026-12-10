"use server";

import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getPartnerOwner, negotiatedRate, partnerHub } from "@/src/partners/monitoria-partner";

export async function saveCommissionAgreement(form: FormData) {
  const owner = await getPartnerOwner();
  const hub = partnerHub();
  if (!owner || !hub) notFound();
  const percent = Number(form.get("percent"));
  const rate = negotiatedRate.safeParse(Math.round(percent * 100));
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

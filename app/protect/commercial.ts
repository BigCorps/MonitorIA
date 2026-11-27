import { notFound, redirect } from "next/navigation";
import { requirePushActor } from "@/src/avisos/push-auth";
import { createClient } from "@/src/lib/supabase/server";

export function requireProtectCommercialPreview() {
  if (process.env.VERCEL_ENV === "production" || process.env.MONITORIA_PROTECT_COMMERCIAL_PREVIEW !== "true") notFound();
}

export const protectPlans = {
  monthly: { title: "Mensal", cents: 4990, unit: "por mês" },
  annual: { title: "Anual", cents: 49990, unit: "por ano" },
} as const;

export function protectMoney(cents: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

export async function protectAccount() {
  requireProtectCommercialPreview();
  let actor;
  try {
    actor = await requirePushActor();
  } catch (error) {
    if (error instanceof Error && error.message === "authentication_required") redirect("/login?next=%2Fprotect%2Fcentral");
    throw error;
  }
  const supabase = await createClient();
  const membership = await supabase.from("organization_members").select("role")
    .eq("organization_id", actor.organizationId).eq("user_id", actor.userId).maybeSingle();
  if (membership.error || !membership.data) throw new Error("protect_membership_unavailable");
  return { ...actor, supabase, canManage: ["owner", "admin"].includes(membership.data.role) };
}

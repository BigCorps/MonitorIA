import { notFound, redirect } from "next/navigation";
import { requirePushActor } from "@/src/avisos/push-auth";
import { createClient } from "@/src/lib/supabase/server";
import { protectCommercialEnabled, protectReleaseAccountAllowed } from "@/src/protect/release";
import { PushAccessError } from "@/src/avisos/push-server";

export function requireProtectCommercial() {
  if (!protectCommercialEnabled()) notFound();
}

export const protectPlans = {
  monthly: { title: "Mensal", cents: 4990, unit: "por mês" },
  annual: { title: "Anual", cents: 49990, unit: "por ano" },
} as const;

export function protectMoney(cents: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

export async function protectDashboardLink(organizationId: string) {
  if (!protectCommercialEnabled()) return null;
  if (!protectReleaseAccountAllowed(organizationId)) return null;
  const supabase = await createClient();
  const { count, error } = await supabase.from("protect_subscriptions").select("site_id", { head: true, count: "exact" })
    .eq("organization_id", organizationId);
  if (error) return { href: "/protect/central", label: "Abrir Central Protect", contracted: null };
  return count
    ? { href: "/dashboard/protect", label: "MonitorIA Protect", contracted: true }
    : { href: "/protect/start", label: "Experimentar Protect", contracted: false };
}

export async function protectAccount(redirectOnAuthenticationRequired = true) {
  requireProtectCommercial();
  let actor;
  try {
    actor = await requirePushActor();
  } catch (error) {
    if (redirectOnAuthenticationRequired && error instanceof Error && error.message === "authentication_required") redirect("/login?next=%2Fprotect%2Fcentral");
    throw error;
  }
  if (!protectReleaseAccountAllowed(actor.organizationId)) {
    throw new PushAccessError(403, "protect_release_unavailable");
  }
  const supabase = await createClient();
  const membership = await supabase.from("organization_members").select("role")
    .eq("organization_id", actor.organizationId).eq("user_id", actor.userId).maybeSingle();
  if (membership.error || !membership.data) throw new Error("protect_membership_unavailable");
  return { ...actor, supabase, canManage: ["owner", "admin"].includes(membership.data.role) };
}

import "server-only";

import { createAdminClient } from "@/src/lib/supabase/admin";

export type DashboardPeriodNotice = {
  kind: "trial" | "monthly" | "vip" | "grace";
  title: string;
  expiresAt: string;
  detailsHref: string;
};

function validTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return value;
}

/**
 * Customer-facing deadline only. Never grants/extends commercial entitlement.
 * Every lookup is constrained to the authenticated user's organization, as
 * resolved by the dashboard before calling this function.
 */
export async function getDashboardPeriodNotice(
  organizationId: string,
): Promise<DashboardPeriodNotice | null> {
  const admin = createAdminClient();
  const [vip, subscriptions, trial] = await Promise.all([
    admin.from("vip_contracts")
      .select("status,billing_cycle,base_period_end,metadata")
      .eq("organization_id", organizationId)
      .in("status", ["active", "grace_period"])
      .order("base_period_end", { ascending: true })
      .limit(1),
    admin.from("camera_subscriptions")
      .select("status,current_period_end,grace_ends_at,metadata")
      .eq("organization_id", organizationId)
      .in("status", ["active", "grace_period"])
      .order("current_period_end", { ascending: true })
      .limit(100),
    admin.from("trial_runs")
      .select("status,capture_ends_at,exploration_ends_at")
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: false })
      .limit(1),
  ]);

  if (vip.error || subscriptions.error || trial.error) {
    console.warn("dashboard_period_unavailable");
  }

  const vipRow = vip.error ? null : vip.data?.[0];
  if (vipRow) {
    const metadata = vipRow.metadata && typeof vipRow.metadata === "object"
      ? (vipRow.metadata as Record<string, unknown>) : {};
    const target = validTimestamp(vipRow.status === "grace_period"
      ? metadata.graceEndsAt ?? vipRow.base_period_end
      : vipRow.base_period_end);
    if (target) return {
      kind: vipRow.status === "grace_period" ? "grace" : "vip",
      title: vipRow.status === "grace_period"
        ? "Tolerância do plano VIP"
        : vipRow.billing_cycle === "annual" ? "Plano anual VIP" : "Mensalidade VIP",
      expiresAt: target,
      detailsHref: "/dashboard/plans",
    };
  }

  const period = (subscriptions.error ? [] : subscriptions.data ?? [])
    .find((row) => validTimestamp(
      row.status === "grace_period" ? row.grace_ends_at : row.current_period_end
    ));
  if (period) {
    const metadata = period.metadata && typeof period.metadata === "object"
      ? (period.metadata as Record<string, unknown>) : {};
    const grace = period.status === "grace_period";
    return {
      kind: grace ? "grace" : metadata.no_charge === true ? "trial" : "monthly",
      title: grace ? "Período de tolerância"
        : metadata.no_charge === true ? "Teste gratuito" : "Mensalidade",
      expiresAt: String(grace ? period.grace_ends_at : period.current_period_end),
      detailsHref: "/dashboard/plans",
    };
  }

  const trialRow = trial.error ? null : trial.data?.[0];
  const trialTarget = trialRow?.status === "running"
    ? validTimestamp(trialRow.capture_ends_at)
    : trialRow?.status === "capture_completed" || trialRow?.status === "exploration"
      ? validTimestamp(trialRow.exploration_ends_at)
      : null;
  return trialTarget ? {
    kind: "trial",
    title: "Período de teste",
    expiresAt: trialTarget,
    detailsHref: "/dashboard/trial",
  } : null;
}

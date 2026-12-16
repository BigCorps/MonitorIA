import { createAdminClient } from "@/src/lib/supabase/admin";
import {managedAssistedSetupState} from "./managed-assisted-setup";
import { hasSyndataAssistedSetup } from "@/src/lib/syndata-pilot-setup";

export type StandardOnboardingState = {
  required: boolean;
  trialMode: string | null;
  trialStatus: string | null;
  trialDurationMinutes: number | null;
};

/**
 * Exige onboarding apenas para organizações Standard sem direitos comerciais.
 * Nunca decide permissão de captura: resolve_camera_entitlement segue autoritativo.
 * Falhas na consulta preservam clientes existentes em vez de bloqueá-los.
 */
export async function getStandardOnboardingState(
  organizationId: string,
): Promise<StandardOnboardingState> {
  const admin = createAdminClient();
  const [account, subs, trial, vip] = await Promise.all([
    admin.from("billing_accounts").select("entitlement_enforcement_enabled,metadata,status")
      .eq("organization_id", organizationId).maybeSingle(),
    admin.from("camera_subscriptions")
      .select("status,current_period_end,grace_ends_at")
      .eq("organization_id", organizationId).in("status", ["active", "grace_period"]),
    admin.from("trial_runs")
      .select("trial_mode,status,duration_minutes")
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("vip_projects")
      .select("status")
      .eq("organization_id", organizationId)
      .neq("status", "cancelled").limit(1),
  ]);
  const trialRow = trial.data;
  const fallback = {
    required: false,
    trialMode: trialRow?.trial_mode ? String(trialRow.trial_mode) : null,
    trialStatus: trialRow?.status ? String(trialRow.status) : null,
    trialDurationMinutes: trialRow?.duration_minutes == null ? null : Number(trialRow.duration_minutes),
  };
  if (account.error || subs.error || trial.error || vip.error) {
    console.error("standard_onboarding_state_unavailable");
    return fallback;
  }
  if (await hasSyndataAssistedSetup(organizationId)) return fallback;
  if (managedAssistedSetupState(account.data?.metadata, account.data?.status)) return fallback;
  if (!account.data || account.data.entitlement_enforcement_enabled === false ||
      (vip.data?.length ?? 0) > 0) return fallback;

  const now = Date.now();
  const hasCurrentSubscription = (subs.data ?? []).some((row) =>
    (row.status === "active" && Date.parse(String(row.current_period_end ?? "")) > now) ||
    (row.status === "grace_period" && Date.parse(String(row.grace_ends_at ?? "")) > now)
  );
  return { ...fallback, required: !hasCurrentSubscription };
}


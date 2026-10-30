import type { SupabaseClient } from "@supabase/supabase-js";

export type LingCircuitDecision = "closed" | "probe" | "cooldown" | "probe_inflight" | "unavailable" | "disabled";
export type LingCircuitPermit = { allowed: boolean; decision: LingCircuitDecision; permitId: string | null };

/** Shared Postgres state, never process-local state on serverless instances. */
export async function acquireLingCircuit(db: SupabaseClient, organizationId: string): Promise<LingCircuitPermit> {
  if (process.env.MONITORIA_LING_CIRCUIT_ENABLED === "false") {
    return { allowed: true, decision: "disabled", permitId: null };
  }
  try {
    const { data, error } = await db.rpc("acquire_monitoria_ling_permit", { p_organization_id: organizationId })
      .abortSignal(AbortSignal.timeout(3000));
    if (error || !data || typeof data.allowed !== "boolean" ||
      !["closed", "probe", "cooldown", "probe_inflight"].includes(data.decision) ||
      (data.allowed && typeof data.permit_id !== "string")) throw new Error("invalid_circuit_response");
    return { allowed: data.allowed, decision: data.decision, permitId: data.permit_id ?? null };
  } catch {
    // A health-control outage must not discard evidence or block the existing pipeline.
    console.error("ling_circuit_acquire_unavailable");
    return { allowed: true, decision: "unavailable", permitId: null };
  }
}

export async function settleLingCircuit(db: SupabaseClient, organizationId: string, permit: LingCircuitPermit | null, success: boolean) {
  if (!permit?.permitId) return;
  try {
    const { error } = await db.rpc("settle_monitoria_ling_permit", {
      p_organization_id: organizationId, p_permit_id: permit.permitId, p_success: success,
    }).abortSignal(AbortSignal.timeout(3000));
    if (error) throw new Error("circuit_settle_failed");
  } catch {
    // Do not turn an already paid valid inference into a retry because telemetry failed.
    console.error("ling_circuit_settle_unavailable");
  }
}

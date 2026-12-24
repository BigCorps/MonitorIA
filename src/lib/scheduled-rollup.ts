import type { createAdminClient } from "./supabase/admin";

type Admin = Pick<ReturnType<typeof createAdminClient>, "rpc">;
type Task = "agent-health" | "processing" | "ai-usage";
type Outcome =
  | { state: "completed"; result: unknown; slot: string }
  | { state: "already_completed" | "busy" | "failed" };

// Only the database can attest to a completed interval. Never run the
// expensive legacy procedure on an ambiguous response or failed request.
export async function scheduledRollup(admin: Admin, task: Task): Promise<Outcome> {
  try {
    const { data, error } = await admin.rpc("run_monitoria_scheduled_rollup_v1", { p_task: task });
    if (!error && typeof data?.slot === "string" && Number.isFinite(Date.parse(data.slot))) {
      if (data.state === "completed" && data.result != null) {
        return { state: data.state, result: data.result, slot: data.slot };
      }
      if (data.state === "already_completed" || data.state === "busy") {
        if (data.state === "busy") console.warn("rollup_deferred", { task });
        return { state: data.state };
      }
    }
    console.error("scheduled_rollup_failed", { task, code: error?.code ?? "invalid_result" });
  } catch {
    console.error("scheduled_rollup_failed", { task, code: "transport" });
  }
  return { state: "failed" };
}

export async function hourlyRollups(admin: Admin) {
  // Independent transactions. Retrying processing must never re-run a
  // successful health aggregation after its raw samples have rotated.
  const health = await scheduledRollup(admin, "agent-health");
  const processing = await scheduledRollup(admin, "processing");
  return { health: health.state, processing: processing.state };
}

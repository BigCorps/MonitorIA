/** Drain small, separately committed protection batches before any normal
 * storage deletion. Never interpret an incomplete response as permission.
 * The previous RPC contract is supported during a rolling deployment. */
type ReadFloor = () => PromiseLike<{ data: unknown; error: unknown }>;
type FloorStatus = "complete" | "rpc_error" | "invalid_result" | "no_progress" | "budget";
export const MAX_FLOOR_PASSES = 32;
export const FLOOR_BUDGET_MS = 45_000;

export async function refreshEvidenceFloors(
  run: ReadFloor,
  clock: () => number = Date.now,
): Promise<{status: FloorStatus; passes: number}> {
  const deadline = clock() + FLOOR_BUDGET_MS;
  let passes = 0;
  while (passes < MAX_FLOOR_PASSES && clock() < deadline) {
    passes++;
    try {
      const { data, error } = await run();
      if (error) return { status: "rpc_error", passes };
      if (!data || typeof data !== "object" || Array.isArray(data))
        return { status: "invalid_result", passes };
      const { assets, clips, events, backlog } = data as Record<string,unknown>;
      const values = [assets, clips, events];
      if (typeof backlog !== "boolean" ||
          !values.every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0))
        return { status: "invalid_result", passes };
      if (clock() >= deadline) return { status: "budget", passes };
      // Require an empty confirmation pass, including with the prior RPC.
      if (values.every(n => n === 0))
        return { status: backlog ? "no_progress" : "complete", passes };
    } catch {
      return { status: "rpc_error", passes };
    }
  }
  return { status: "budget", passes };
}

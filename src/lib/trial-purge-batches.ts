/** The expired trial stays eligible for the next scheduled cycle until the
 * canonical finalizer explicitly confirms purged. A slow or failed batch
 * never becomes a false completion. No extra cron or change of expiry. */
export const TRIAL_PURGE_EVENT_BATCH_SIZE = 100;
export const TRIAL_PURGE_MAX_BATCHES = 3;
export const TRIAL_PURGE_START_BUDGET_MS = 30_000;

type PurgeBatch = {
  success: true;
  status: "pending" | "purged";
  trialId: string;
  eventsDeleted?: number;
};

function validatePurgeBatch(data: unknown, trialId: string): PurgeBatch {
  if (!data || typeof data !== "object") throw new Error("trial_purge_invalid_result");
  const batch = data as Partial<PurgeBatch>;
  if (batch.success !== true || batch.trialId !== trialId ||
      !["pending", "purged"].includes(batch.status ?? "") ||
      (batch.status === "pending" && (!Number.isSafeInteger(batch.eventsDeleted) ||
       Number(batch.eventsDeleted) < 0 || Number(batch.eventsDeleted) > TRIAL_PURGE_EVENT_BATCH_SIZE))) {
    throw new Error("trial_purge_invalid_result");
  }
  return batch as PurgeBatch;
}

export async function purgeTrialMetadataBatches(
  trialId: string,
  startedAt: number,
  run: (limit: number) => Promise<unknown>,
  now = Date.now,
) {
  let eventsDeleted = 0;
  let batches = 0;
  let purge: PurgeBatch | undefined;
  while (batches < TRIAL_PURGE_MAX_BATCHES &&
      now() - startedAt < TRIAL_PURGE_START_BUDGET_MS) {
    purge = validatePurgeBatch(await run(TRIAL_PURGE_EVENT_BATCH_SIZE), trialId);
    batches++;
    if (purge.status === "purged") {
      return {status:"purged" as const, batches, batchEventsDeleted:eventsDeleted, purge};
    }
    eventsDeleted += purge.eventsDeleted ?? 0;
  }
  return {status:"metadata_pending" as const, batches, batchEventsDeleted:eventsDeleted, purge};
}

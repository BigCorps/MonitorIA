import { z } from "zod";
import { AnalyzedEventSchema, type AnalyzedEvent } from "@/src/contracts/analyzed-event";

const claim = z.object({
  event_id: z.string().uuid(),
  lease: z.string().uuid(),
  organization_id: z.string().uuid(),
  analyzed_payload: z.unknown(),
  short_memory_enabled: z.boolean(),
  vehicle_memory_enabled: z.boolean(),
});

type ContinuityEffects = { lease: string; organizationId: string; eventId: string; analysis: AnalyzedEvent };
type Database = {
  rpc: (name: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
};

export async function runVipMosaicOperationalDelivery(db: Database, effects: {
  people: (input: ContinuityEffects) => Promise<unknown>;
  vehicles: (input: ContinuityEffects) => Promise<unknown>;
}) {
  const summary = { completed: 0, deferred: 0 };
  const result = await db.rpc("claim_vip_mosaic_operational_delivery", { p_limit: 4 });
  if (result.error) throw new Error("vip_mosaic_operational_delivery_claim_failed");
  const jobs = z.array(claim).max(4).parse(result.data);

  await Promise.all(jobs.map(async (job) => {
    let success = false;
    try {
      if (job.short_memory_enabled || job.vehicle_memory_enabled) {
        const input = {
          lease: job.lease, organizationId: job.organization_id, eventId: job.event_id,
          analysis: AnalyzedEventSchema.parse(job.analyzed_payload),
        };
        if (job.short_memory_enabled && !await effects.people(input)) throw new Error("vip_people_continuity_failed");
        if (job.vehicle_memory_enabled && !await effects.vehicles(input)) throw new Error("vip_vehicle_continuity_failed");
      }
      success = true;
    } catch {
      // Leave the canonical event intact. The same effects can be retried.
    }
    try {
      const finished = await db.rpc("finish_vip_mosaic_operational_delivery", {
        p_event_id: job.event_id, p_lease: job.lease, p_success: success,
      });
      if (success && !finished.error && finished.data === true) {
        summary.completed++;
        return;
      }
    } catch {
      // If finishing fails, the lease eventually expires for another cycle.
    }
    summary.deferred++;
  }));

  return summary;
}

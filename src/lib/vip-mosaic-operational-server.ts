import { persistEventPersonAppearanceAndContinuity } from "./event-continuity";
import { persistEventVehicleAppearanceAndContinuity } from "./event-vehicle-continuity";
import type { createAdminClient } from "./supabase/admin";
import { runVipMosaicOperationalDelivery } from "./vip-mosaic-operational-delivery";

export async function drainVipMosaicOperationalDelivery(db: ReturnType<typeof createAdminClient>) {
  const signal = AbortSignal.timeout(20_000);
  const strict = (lease: string, eventId: string) => ({
    from(table: string) {
      return {
        select: (columns: string) => db.from(table).select(columns).abortSignal(signal).throwOnError(),
        update: (values: Record<string, unknown>) => db.from(table).update(values).abortSignal(signal).throwOnError(),
      };
    },
    rpc: async (effect: string) => db.rpc("apply_vip_mosaic_operational_effect", {
      p_event: eventId, p_lease: lease, p_effect: effect,
    }).abortSignal(signal).throwOnError(),
  });

  try {
    // The same drain can be requested by several simultaneous publications.
    // The SQL claim caps concurrency across all HTTP handlers and the cron.
    for (let batch = 0; batch < 3 && !signal.aborted; batch++) {
      const summary = await runVipMosaicOperationalDelivery({
        rpc: (name, args) => db.rpc(name, args).abortSignal(
          name === "finish_vip_mosaic_operational_delivery" ? AbortSignal.timeout(3_000) : signal,
        ),
      }, {
        people: ({ lease, organizationId, eventId, analysis }) => persistEventPersonAppearanceAndContinuity({
          supabase: strict(lease, eventId), organizationId, eventId, people: analysis.people, sessionSignals: analysis.sessionSignals, zones: [],
        }),
        vehicles: ({ lease, organizationId, eventId, analysis }) => persistEventVehicleAppearanceAndContinuity({
          supabase: strict(lease, eventId), organizationId, eventId, vehicles: analysis.vehicles,
        }),
      });
      if (summary.completed + summary.deferred < 4) break;
    }
  } catch {
    if (!signal.aborted) console.warn("vip_mosaic_operational_delivery_unavailable");
  }
}

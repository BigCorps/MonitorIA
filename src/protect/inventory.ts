import { z } from "zod";

const uuid = z.string().uuid().transform(value => value.toLowerCase());
const epoch = z.number().int().min(0).max(32_503_680_000);
const device = z.object({
  id: uuid,
  name: z.string().trim().min(1).max(80),
  operator: z.string().trim().max(80),
  state: z.enum(["unknown", "connected", "checking", "absent", "paused"]),
  last_detection: epoch.nullable(),
  paused_until: epoch,
  revision: z.number().int().min(0).max(2_147_483_646),
}).strict();

export const protectInventoryInput = z.object({
  site_id: uuid,
  sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  captured_at: epoch,
  network: z.enum(["unknown", "confirmed", "interrupted"]),
  complete: z.boolean(),
  events: z.array(z.object({ id: uuid, device: uuid, kind: z.enum(["absent", "returned"]), at: epoch }).strict()).max(100),
  removed_ids: z.array(uuid).max(1500),
  devices: z.array(device).max(1500)
    .refine(devices => new Set(devices.map(item => item.id)).size === devices.length),
}).strict().refine(body => {
  const retired = new Set(body.removed_ids);
  return retired.size === body.removed_ids.length && body.devices.every(item => !retired.has(item.id)) &&
    new Set(body.events.map(event => event.id)).size === body.events.length;
});

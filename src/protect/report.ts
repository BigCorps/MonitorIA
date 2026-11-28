import { z } from "zod";

const count = z.number().int().nonnegative();
const uuid = z.string().uuid();
const occurrence = z.object({
  id: uuid,
  device_name: z.string(),
  kind: z.enum(["absent", "returned"]),
  observed_at: z.string().datetime({ offset: true }),
});

export const protectDailyReport = z.array(z.object({
  siteId: uuid,
  name: z.string(),
  timezone: z.string(),
  devices: count,
  contact: z.boolean(),
  absences: count,
  returns: count,
  pending: count,
  outageSeconds: count,
  absenceSeconds: count,
  sent: count,
  incidents: z.array(z.object({
    id: uuid,
    cause: z.enum(["network", "installation"]),
    starts: z.string().datetime({ offset: true }),
    ends: z.string().datetime({ offset: true }),
    remains_open: z.boolean(),
  })).max(10),
  top: z.array(z.object({ id: uuid, name: z.string(), absences: count })).max(5),
  events: z.array(occurrence).max(10),
})).max(100);

export type ProtectDailyReport = z.infer<typeof protectDailyReport>;

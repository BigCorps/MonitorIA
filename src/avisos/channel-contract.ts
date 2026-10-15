import { z } from "zod";
/** Future queue contract only. This neither reserves credits nor authorizes a send. */
export const FutureAvisoChannelSchema = z.object({
  channel: z.enum(["push", "sms", "whatsapp"]),
  creditReservationId: z.string().uuid().nullable(),
}).strict().refine(value => value.channel === "push" ? value.creditReservationId === null : value.creditReservationId !== null);

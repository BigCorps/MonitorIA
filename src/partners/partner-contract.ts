import { z } from "zod";

export const negotiatedRate = z.number().int().min(500).max(4000);
const paymentStage = z.enum(["pending", "available", "paid", "reversed"]);
const positiveOrZero = z.number().int().nonnegative().safe();
const safeDate = z.string().datetime({ offset: true });

export const partnerSnapshot = z.object({
  status: z.literal("active"),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
  commissionBasisPoints: negotiatedRate.nullable(),
  referred: positiveOrZero,
  trial: positiveOrZero.nullable(),
  paidCustomers: positiveOrZero.nullable(),
  contractedCameras: positiveOrZero.nullable(),
  referrals: z.array(z.object({ status: z.enum(["referred", "qualified", "converted", "cancelled"]), referredAt: safeDate })).max(50),
  balances: z.object({ pending: positiveOrZero, available: positiveOrZero, paid: positiveOrZero, refundDebits: positiveOrZero }),
  payments: z.array(z.object({
    type: z.enum(["recurring", "guided_installation"]),
    amountCents: positiveOrZero, refundDebitCents: positiveOrZero, status: paymentStage, receivedAt: safeDate,
  })).max(50),
  agreements: z.array(z.object({ agreedAt: safeDate, effectiveAt: safeDate, basisPoints: negotiatedRate })).max(20),
});

const applicationStatus = z.enum(["pending", "approved", "declined"]);
export const partnerApplication = z.object({
  monitoria_user: z.string().uuid(),
  organization_id: z.string().uuid(),
  organization_name: z.string().min(1).max(160),
  email: z.string().email().max(254),
  status: applicationStatus,
  requested_at: safeDate,
});
export type PartnerApplication = z.infer<typeof partnerApplication>;

export const adminMembership = z.object({
  membershipId: z.string().uuid(),
  companyName: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/),
  linkedUser: z.string().uuid().nullable(),
  currentRate: negotiatedRate.nullable(),
  balances: z.object({ pending: positiveOrZero, available: positiveOrZero, paid: positiveOrZero, refundDebits: positiveOrZero }),
});


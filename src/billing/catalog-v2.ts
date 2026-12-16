import { z } from "zod";
import { calculateVolumePricing } from "./pricing";
import type { CameraPlanSelection } from "./types";

const commercialPlanCodes = ["basic", "standard", "intensive"] as const;
export const catalogPlanCode = z.enum(commercialPlanCodes);
const cents = z.number().int().positive().max(1_000_000);
const days = z.number().int().positive().max(365);
const rates = z.object({ basic: cents, standard: cents, intensive: cents }).strict();
export const catalogSchema = z.object({
  version: z.string().regex(/^monitoria-2\.[0-9]+\.[0-9]+-candidate\.[0-9]+$/),
  currency: z.literal("BRL"),
  plans: z.array(z.object({
    code: catalogPlanCode, displayName: z.string().min(1).max(40), amountCents: cents,
    metadataRetentionDays: days, localEvidenceDays: days, cloudEvidenceDays: days.nullable(),
    features: z.array(z.enum(["pesquisa", "app", "avisos", "pdv", "relatorios_avancados"])).min(1).max(5),
  }).strict()).length(3),
  bands: z.array(z.object({
    minimumPosition: z.number().int().positive(),
    maximumPosition: z.number().int().positive().nullable(),
    amountCents: rates,
  }).strict()).length(6),
  addOns: z.object({ guidedInstallationCents: cents, noticesMonthlyCents: cents, protectMonthlyCents: cents,
    communicationPackages: z.literal("existing"),
    storagePackages: z.literal("existing_prices_independent_gb"),
  }).strict(),
}).strict().superRefine((data, ctx) => {
  const totals = Object.fromEntries(data.plans.map((plan) => [plan.code, plan.amountCents]));
  let next = 1;
  let prior = { ...totals };
  for (const [index, band] of data.bands.entries()) {
    if (band.minimumPosition !== next || (band.maximumPosition === null) !== (index === data.bands.length - 1)
      || band.maximumPosition !== null && band.maximumPosition < band.minimumPosition
      || commercialPlanCodes.some((code) => !totals[code] || band.amountCents[code] > prior[code]
        || index === 0 && band.amountCents[code] !== totals[code])) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["bands", index], message: "Faixas de preço incompatíveis." });
      return;
    }
    next = (band.maximumPosition ?? 0) + 1;
    prior = band.amountCents;
  }
});

export type CandidateCatalog = z.infer<typeof catalogSchema>;

// Expose features only, never candidate prices, to the commercial preview.
export type CandidatePlanFeatures = Pick<CandidateCatalog["plans"][number],
  "code" | "displayName" | "metadataRetentionDays" | "localEvidenceDays" | "cloudEvidenceDays" | "features">;

export function candidatePlanFeatures(catalog: CandidateCatalog): CandidatePlanFeatures[] {
  return catalog.plans.map(({ code, displayName, metadataRetentionDays, localEvidenceDays, cloudEvidenceDays, features }) => ({
    code, displayName, metadataRetentionDays, localEvidenceDays, cloudEvidenceDays, features,
  }));
}

export const candidateCameraQuantity = z.number().int().min(1).max(999);

export function quoteCandidate(catalog: CandidateCatalog, cameras: CameraPlanSelection[]) {
  candidateCameraQuantity.parse(cameras.length);
  return {
    catalogVersion: catalog.version,
    ...calculateVolumePricing({ selections: cameras, plans: catalog.plans, tiers: [], fixedMarginalBands: catalog.bands }),
  };
}

export function quoteCandidateCount(catalog: CandidateCatalog, planCode: z.infer<typeof catalogPlanCode>, quantity: number) {
  candidateCameraQuantity.parse(quantity);
  return quoteCandidate(catalog, Array.from({ length: quantity }, (_, index) => ({
    cameraId: `camera-${index + 1}`, cameraName: `Câmera ${index + 1}`, planCode,
  })));
}

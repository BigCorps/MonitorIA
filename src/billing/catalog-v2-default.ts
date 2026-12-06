import { catalogSchema } from "./catalog-v2";

export const candidateCatalog = catalogSchema.parse({
  version: "monitoria-2.0.0-candidate.1",
  currency: "BRL",
  plans: [
    { code: "basic", displayName: "Econômico", amountCents: 3990, metadataRetentionDays: 365,
      localEvidenceDays: 3, cloudEvidenceDays: null, features: ["pesquisa", "app"] },
    { code: "standard", displayName: "Equilibrado", amountCents: 5990, metadataRetentionDays: 365,
      localEvidenceDays: 30, cloudEvidenceDays: 3, features: ["pesquisa", "app"] },
    { code: "intensive", displayName: "Detalhado", amountCents: 9990, metadataRetentionDays: 365,
      localEvidenceDays: 30, cloudEvidenceDays: 3, features: ["pesquisa", "app", "avisos", "pdv", "relatorios_avancados"] },
  ],
  bands: [
    { minimumPosition: 1, maximumPosition: 2, amountCents: { basic: 3990, standard: 5990, intensive: 9990 } },
    { minimumPosition: 3, maximumPosition: 4, amountCents: { basic: 3590, standard: 5590, intensive: 9590 } },
    { minimumPosition: 5, maximumPosition: 8, amountCents: { basic: 3190, standard: 5190, intensive: 9190 } },
    { minimumPosition: 9, maximumPosition: 16, amountCents: { basic: 2790, standard: 4790, intensive: 8790 } },
    { minimumPosition: 17, maximumPosition: 24, amountCents: { basic: 2390, standard: 4390, intensive: 8390 } },
    { minimumPosition: 25, maximumPosition: null, amountCents: { basic: 1990, standard: 3990, intensive: 7990 } },
  ],
  addOns: {
    guidedInstallationCents: 29990, noticesMonthlyCents: 1990, protectMonthlyCents: 4990,
    communicationPackages: "existing", storagePackages: "existing_prices_independent_gb",
  },
});

export function parseCandidateCatalog(value: string | undefined) {
  return value ? catalogSchema.parse(JSON.parse(value)) : candidateCatalog;
}


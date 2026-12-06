import "server-only";

import { z } from "zod";
import { isInternalOperatorEmail } from "@/src/lib/internal-operator";
import { catalogPlanCode } from "./catalog-v2";
import { parseCandidateCatalog } from "./catalog-v2-default";

const previewEntitlement = z.object({
  organizationId: z.string().uuid(),
  catalogVersion: z.string(),
  planCodes: z.array(catalogPlanCode).min(1).max(3),
  noticesAddOn: z.boolean(),
}).strict();

export function candidateNotices(organizationId: string, userEmail: string | null) {
  const raw = process.env.MONITORIA_COMMERCIAL_PREVIEW_ENTITLEMENT;
  if (process.env.MONITORIA_COMMERCIAL_PREVIEW_ENABLED !== "1" || !raw || !isInternalOperatorEmail(userEmail)) return null;
  const preview = previewEntitlement.parse(JSON.parse(raw));
  if (preview.organizationId !== organizationId) return null;
  const catalog = parseCandidateCatalog(process.env.MONITORIA_CATALOG_V2_JSON);
  if (preview.catalogVersion !== catalog.version) return null;
  return { recurringCents: catalog.addOns.noticesMonthlyCents, included: preview.noticesAddOn ||
    catalog.plans.some((plan) => preview.planCodes.includes(plan.code) && plan.features.includes("avisos")) };
}

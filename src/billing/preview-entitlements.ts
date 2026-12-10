import "server-only";

import { z } from "zod";
import { isInternalOperatorEmail } from "@/src/lib/internal-operator";
import { catalogPlanCode } from "./catalog-v2";
import { parseCandidateCatalog } from "./catalog-v2-default";

const previewEntitlement = z.object({
  organizationId: z.string().uuid(),
  catalogVersion: z.string(),
  cameras: z.record(z.string().uuid(), z.object({
    planCode: catalogPlanCode,
    noticesAddOn: z.boolean(),
  }).strict()),
}).strict();

export function candidateNotices(organizationId: string, userEmail: string | null, cameras: { id: string; name: string }[]) {
  const raw = process.env.MONITORIA_COMMERCIAL_PREVIEW_ENTITLEMENT;
  if (process.env.MONITORIA_COMMERCIAL_PREVIEW_ENABLED !== "1" || !raw || !isInternalOperatorEmail(userEmail)) return null;
  const preview = z.string().transform((value, ctx): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid preview configuration" });
      return z.NEVER;
    }
  }).pipe(previewEntitlement).safeParse(raw);
  if (!preview.success || preview.data.organizationId !== organizationId) return null;
  const catalog = parseCandidateCatalog(process.env.MONITORIA_CATALOG_V2_JSON);
  if (preview.data.catalogVersion !== catalog.version) return null;
  const assignments = preview.data.cameras;
  return {
    monthlyPerCameraCents: catalog.addOns.noticesMonthlyCents,
    cameras: cameras.flatMap(({ id, name }) => {
      const assignment = assignments[id];
      if (!assignment) return [];
      const plan = catalog.plans.find((entry) => entry.code === assignment.planCode);
      if (!plan) return [];
      const included = plan.features.includes("avisos");
      return [{ id, name, plan: plan.displayName, included, active: included || assignment.noticesAddOn }];
    }),
  };
}

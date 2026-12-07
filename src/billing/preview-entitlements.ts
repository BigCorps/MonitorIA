import "server-only";
import { commercialPreviewEnabled } from "@/src/billing/commercial-preview-gates";

import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { candidateAssignment, candidateCameraRights } from "./camera-rights-candidate";
import { parseCandidateCatalog } from "./catalog-v2-default";

const previewEntitlement = z.object({
  organizationId: z.string().uuid(),
  catalogVersion: z.string(),
  cameras: z.record(z.string().uuid(), candidateAssignment.extend({
    processing: z.enum(["local", "cloud"]).default("local"),
  })),
}).strict();

/** Feature flag + active VIP project, not an organization allowlist. */
export async function commercialPreviewForOrganization(organizationId: string | undefined) {
  if (!commercialPreviewEnabled() || !organizationId) return false;
  const { count, error } = await createAdminClient().from("vip_projects")
    .select("id", { count: "exact", head: true }).eq("organization_id", organizationId).eq("status", "active");
  return !error && (count ?? 0) > 0;
}

/** Only preview assignments from the exact authenticated workspace are read. */
export async function candidateNotices(organizationId: string, role: string, cameras: { id: string; name: string }[]) {
  const raw = process.env.MONITORIA_COMMERCIAL_PREVIEW_ENTITLEMENT;
  if (!raw || !["owner", "admin"].includes(role) || !await commercialPreviewForOrganization(organizationId)) return null;
  try {
    const input: unknown = JSON.parse(raw);
    const parsed = z.array(previewEntitlement).max(100).safeParse(Array.isArray(input) ? input : [input]);
    if (!parsed.success) return null;
    const matches = parsed.data.filter(item => item.organizationId === organizationId);
    if (matches.length !== 1) return null;
    const preview = matches[0];
    const catalog = parseCandidateCatalog(process.env.MONITORIA_CATALOG_V2_JSON);
    if (preview.catalogVersion !== catalog.version) return null;
    return {
      cameras: cameras.flatMap(({ id, name }) => {
        const assignment = preview.cameras[id];
        if (!assignment) return [];
        const rights = candidateCameraRights(assignment);
        const plan = catalog.plans.find(entry => entry.code === assignment.planCode);
        if (!rights?.monitoring || !plan) return [];
        return [{ id, name, plan: plan.displayName, included: rights.noticesIncluded, active: rights.notices }];
      }),
    };
  } catch {
    return null;
  }
}

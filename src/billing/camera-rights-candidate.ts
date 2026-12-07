import { z } from "zod";
import { catalogPlanCode } from "./catalog-v2";

export const candidateAssignment = z.object({
  planCode: z.union([catalogPlanCode, z.literal("off")]),
  processing: z.enum(["local", "cloud"]),
  noticesAddOn: z.boolean(),
}).strict();

export type CandidateAssignment = z.infer<typeof candidateAssignment>;

/** Commercial candidate only. Never use as proof of payment or a live entitlement. */
export function candidateCameraRights(input: CandidateAssignment) {
  const assignment = candidateAssignment.safeParse(input);
  if (!assignment.success) return null;
  const { planCode, processing, noticesAddOn } = assignment.data;
  if (planCode === "off") return {
    monitoring: false, search: false, app: false, notices: false, noticesIncluded: false,
    pdv: false, advancedReports: false, evidenceDays: 0, metadataDays: 0,
  };
  if (planCode === "basic" && processing === "cloud") return null;
  const detailed = planCode === "intensive";
  return {
    monitoring: true, search: true, app: true, notices: detailed || noticesAddOn,
    noticesIncluded: detailed, pdv: detailed, advancedReports: detailed,
    evidenceDays: processing === "cloud" || planCode === "basic" ? 3 : 30,
    metadataDays: 365,
  };
}

export function candidateCameraRightsForScope(
  cameraIds: readonly string[],
  assignments: Readonly<Record<string, CandidateAssignment>>,
) {
  return [...new Set(cameraIds)].flatMap(cameraId => {
    if (!Object.hasOwn(assignments, cameraId)) return [];
    const rights = candidateCameraRights(assignments[cameraId]);
    return rights ? [{ cameraId, ...rights }] : [];
  });
}

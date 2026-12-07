import { z } from "zod";
import { candidateCameraQuantity, catalogPlanCode } from "@/src/billing/catalog-v2";

export const candidatePath = "/onboarding/monitoria-2";
export const candidateResume = `${candidatePath}?retomar=1`;
export const candidateStage = z.enum(["quantity", "platform", "company", "connect", "cameras", "choose"]);
export const candidatePlatforms = z.enum(["windows", "linux", "cloud"]);
export const cloudEquipment = z.enum(["ip_camera", "dvr_nvr", "unknown"]);
export const candidateDraft = z.object({
  version: z.literal(1),
  savedAt: z.number().finite(),
  stage: candidateStage,
  quantity: candidateCameraQuantity,
  plan: catalogPlanCode.optional(),
  platform: candidatePlatforms.optional(),
  company: z.string().max(160),
  method: z.enum(["automatic", "advanced"]),
  equipment: cloudEquipment.optional(),
}).strict();

export type CandidateDraft = z.infer<typeof candidateDraft>;
export const draftLifetimeMs = 7 * 24 * 60 * 60 * 1000;

export function resumableDraft(value: unknown, now: number) {
  const result = candidateDraft.safeParse(value);
  if (!result.success || result.data.savedAt > now || now - result.data.savedAt > draftLifetimeMs) return null;
  const draft = result.data;
  const stage = candidateStage.options.indexOf(draft.stage);
  if (stage > 1 && !draft.platform) return { ...draft, stage: "platform" as const };
  if (stage > 2 && draft.company.trim().length < 2) return { ...draft, stage: "company" as const };
  return draft;
}


/** A landing selection is a suggestion, not a subscription. Explicit off always wins. */
export function candidateCommercialChoice(
  explicit: z.infer<typeof catalogPlanCode> | "off" | undefined,
  suggested: z.infer<typeof catalogPlanCode> | undefined,
  local: boolean,
) {
  const selected = explicit ?? suggested ?? "off";
  return !local && selected === "basic" ? "off" : selected;
}

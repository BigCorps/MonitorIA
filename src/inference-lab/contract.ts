import { z } from "zod";
import { VIP_LING_MODEL } from "@/src/ai/model-policy";

export const historyVersion = "monitoria-history/1";
export const replayVersion = "monitoria-replay/1";
export const reviewModes = ["reference", "deterministic", "qwen"] as const;
export const verdicts = ["Correto", "Parcialmente correto", "Incorreto", "Inconclusivo", "Evidência insuficiente"] as const;
export const historySelection = z.object({ eventIds: z.array(z.string().uuid()).min(1).max(8) }).strict()
  .refine(({ eventIds }) => new Set(eventIds).size === eventIds.length);

export function historicalEngine(provider: string, model: string) {
  if (provider === "openai" && model === "gpt-6-luna") return "Luna";
  if (provider === "deepinfra" && model === VIP_LING_MODEL) return "Ling";
  return null;
}

export function historicalAssetPath(path: unknown, organizationId: string, cameraId: string) {
  if (typeof path !== "string" || path.length > 512) return false;
  const [organization, camera, ...remaining] = path.split("/");
  return organization === organizationId && camera === cameraId && remaining.length >= 1 &&
    remaining.every((part) => /^[A-Za-z0-9_.-]+$/.test(part) && part !== "." && part !== "..");
}

export type HistoryCase = {
  eventId: string;
  cameraId: string;
  startedAt: string;
  endedAt: string;
  kind: string;
  reference: {
    engine: "Luna" | "Ling";
    provider: string;
    model: string;
    latencyMs: number | null;
    estimatedCostUsd: number | null;
    analysis: unknown;
  };
  frames: { assetId: string; capturedAt: string; mimeType: "image/jpeg" | "image/png"; base64: string }[];
  clip: { assetId: string; capturedAt: string | null; sha256: string | null } | null;
  missingAssets: number;
};

const frameExport = z.object({
  assetId: z.string().uuid(), capturedAt: z.string().datetime({ offset: true }),
  mimeType: z.enum(["image/jpeg", "image/png"]),
  base64: z.string().max(900_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
export const historyExport = z.object({
  schemaVersion: z.literal(historyVersion),
  organizationId: z.string().uuid(),
  cases: z.array(z.object({
    eventId: z.string().uuid(), cameraId: z.string().uuid(),
    startedAt: z.string().datetime({ offset: true }), endedAt: z.string().datetime({ offset: true }), kind: z.string(),
    reference: z.object({
      engine: z.enum(["Luna", "Ling"]), provider: z.string(), model: z.string(),
      estimatedCostUsd: z.number().nonnegative().nullable(), latencyMs: z.number().nonnegative().nullable(),
      analysis: z.custom<unknown>((value) => value !== undefined),
    }),
    frames: z.array(frameExport).max(8),
    clip: z.object({ assetId: z.string().uuid(), capturedAt: z.string().datetime({ offset: true }).nullable(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable() }).nullable(),
    missingAssets: z.number().int().nonnegative(),
  })).min(1).max(8),
}).refine(({ cases }) => new Set(cases.map((item) => item.eventId)).size === cases.length);

export const replayReport = z.object({
  schemaVersion: z.literal(replayVersion),
  organizationId: z.string().uuid(),
  manifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  externalAiCalls: z.literal(0),
  cases: z.array(z.object({
    eventId: z.string().uuid(),
    cameraId: z.string().uuid(),
    status: z.enum(["completed", "inconclusive", "timed_out", "backend_error", "cancelled", "evidence_unavailable", "replay_failed"]),
    firstObservedMs: z.number().nonnegative().nullable().optional(),
    elapsedMs: z.number().nonnegative().optional(),
    cpuSeconds: z.number().nonnegative().optional(),
    peakProcessRssBytes: z.number().nonnegative().optional(),
    evidenceMode: z.enum(["original_frames", "sampled_preserved_clip"]).optional(),
    duplicateEvidenceFrames: z.number().int().nonnegative().optional(),
    evidenceError: z.string().max(64).optional(),
    inference: z.object({
      resultRevision: z.number().optional(),
      observedPeople: z.number().nullable().optional(),
      observedVehicles: z.number().nullable().optional(),
      operationEvents: z.array(z.unknown()).optional(),
      coverage: z.unknown().optional(),
      limitations: z.array(z.string()).optional(),
      stagesMs: z.unknown().optional(),
      multimodal: z.unknown().optional(),
      multimodalRouting: z.unknown().optional(),
    }).optional(),
  })).max(8),
}).refine(({ cases }) => new Set(cases.map((item) => item.eventId)).size === cases.length);

export function replayMatches(
  report: z.infer<typeof replayReport>,
  manifest: { organizationId: string; cases: HistoryCase[] },
  sha256: string,
) {
  return report.organizationId === manifest.organizationId && report.manifestSha256 === sha256 &&
    report.cases.every((item) => manifest.cases.some((original) => original.eventId === item.eventId && original.cameraId === item.cameraId));
}

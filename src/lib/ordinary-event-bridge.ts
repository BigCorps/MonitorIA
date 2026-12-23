import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { AuthenticatedAgentCamera } from "./agent-camera";
import { AnalyzedEventSchema } from "../contracts/analyzed-event";
import { CameraProfileSchema } from "../contracts/camera-profile";
import { normalizeAnalyzedEventZones } from "./event-analysis";
import { qualifyLocalMarketEvent } from "./dreams-market-visual-pilot";
import type { FrozenEventAnalysisContext } from "./event-ingestion-context";
import type { VisionPlanOutcome } from "../vision/types";
import { lookupAutoScope } from "./ordinary-auto-registry";
import { hasNoFiscalBinding } from "./ordinary-auto-market";

const id = z.string().uuid();
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const stationSchema = z.object({
  organizationId: id, cameraId: id, agentId: id, digest: revision,
  mode: z.enum(["shadow", "canary", "live", "drain", "market_auto"]), canaryId: id.optional(),
}).strict().refine(s => (s.mode === "canary") === Boolean(s.canaryId));

function stations() {
  if (process.env.MONITORIA_ORDINARY_EVENTS_ENABLED !== "1") return [];
  try {
    const configured = process.env.MONITORIA_ORDINARY_EVENT_STATIONS ?? "[]";
    // Bound the private configuration bytes, not the number of registered cameras.
    if (Buffer.byteLength(configured, "utf8") > 1024 * 1024) return [];
    const parsed = z.array(stationSchema).parse(JSON.parse(configured));
    if (new Set(parsed.map(s => s.cameraId)).size !== parsed.length ||
        new Set(parsed.map(s => s.digest)).size !== parsed.length) return [];
    return parsed;
  } catch {
    return [];
  }
}

type Admission = { mode: "live" | "shadow"; canaryId?: string; autoMarket?: true };

export function ordinaryEventAdmission(input: AuthenticatedAgentCamera, cameraId: string): Admission | undefined {
  if (input.agent.platform !== "linux" || input.agent.androidMode) return undefined;
  const station = stations().find(s => s.agentId === input.agent.id &&
    s.organizationId === input.camera.organizationId && s.cameraId === cameraId);
  // Legacy bearer Auth remains the same for the installed pilot Agents.
  // The new mode MUST pass the asynchronous fiscal-exclusion check.
  return station && station.mode !== "drain" && station.mode !== "market_auto" ? {
    mode: station.mode === "live" ? "live" : "shadow",
    canaryId: station.canaryId,
  } : undefined;
}

/** Auto activation applies only to already authenticated/provisioned stations.
 * No change to the explicitly configured legacy modes. */
export async function resolveOrdinaryEventAdmission(input: AuthenticatedAgentCamera, cameraId: string): Promise<Admission | undefined> {
  const legacy = ordinaryEventAdmission(input, cameraId);
  if (legacy) return legacy;
  if (input.agent.platform !== "linux" || input.agent.androidMode ||
      !await resolveAutoMarketStationConfigured(input.camera.organizationId, input.agent.id, cameraId) ||
      !await hasNoFiscalBinding(input, cameraId)) return undefined;
  return { mode: "live", autoMarket: true };
}

export function autoMarketStationConfigured(organizationId: string, agentId: string, cameraId: string) {
  return process.env.MONITORIA_ORDINARY_AUTO_MARKET_ENABLED === "1" && stations().some(s => s.mode === "market_auto" && s.organizationId === organizationId &&
    s.agentId === agentId && s.cameraId === cameraId);
}

export async function resolveAutoMarketStationConfigured(organizationId: string, agentId: string, cameraId: string) {
  // Explicit configuration, including drain, always overrides auto.
  if (stations().some(s => s.cameraId === cameraId))
    return autoMarketStationConfigured(organizationId, agentId, cameraId);
  return Boolean(await lookupAutoScope({ organizationId, agentId, cameraId }));
}

export async function resolveStationScope(authorization: string | null) {
  const configured = stationScope(authorization);
  if (configured) return configured;
  const dynamic = await lookupAutoScope(null, authorization);
  return dynamic && !stations().some(s => s.cameraId === dynamic.cameraId) ? dynamic : null;
}

function configuredStation(authorization: string | null) {
  const token = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) return null;
  const digest = createHash("sha256").update(token).digest();
  return stations().find(s => timingSafeEqual(Buffer.from(s.digest, "hex"), digest));
}

// Called only on an authorized, empty claim. A past job's final mode can be
// shadow after a live fallback, so check the configured admission instead.
export function allowsIdleHint(authorization: string | null, scope: {
  organizationId: string; agentId: string; cameraId: string;
}): boolean {
  const station = configuredStation(authorization);
  return station?.mode === "shadow" && station.organizationId === scope.organizationId &&
    station.agentId === scope.agentId && station.cameraId === scope.cameraId;
}

export function stationScope(authorization: string | null) {
  const station = configuredStation(authorization);
  return station ? { organizationId: station.organizationId, agentId: station.agentId, cameraId: station.cameraId } : null;
}

const ms = z.number().finite().min(0).max(600_000);
const metrics = z.object({
  cpuSeconds: z.number().finite().min(0).max(3600),
  childCpuSeconds: z.number().finite().min(0).max(3600),
  processRssBytes: z.number().int().nonnegative().max(32 * 1024 ** 3),
  processingMs: ms, queueMs: ms, durationMs: z.number().int().min(0).max(900_000),
  detectorMs: ms.optional(),
  detectorThreadCpuMs: ms.optional(),
  detectorRssBytes: z.number().int().nonnegative().max(32 * 1024 ** 3).optional(),
  coverage: z.object({
    frames: z.number().int().min(0).max(1536),
    sampledMs: z.number().int().min(0).max(900_000),
    gaps: z.array(z.string().regex(/^[a-z_]{1,48}$/)).max(24),
  }).strict(),
  qwen: z.enum(["not_needed", "deferred", "completed", "inconclusive"]),
  qwenCalls: z.number().int().min(0).max(1),
  qwenMs: ms,
  qwenQueueMs: ms,
}).strict();

export const ordinaryPublication = z.object({
  ingestionId: id, lease: id, eventId: id,
  profileRevision: revision.nullable(),
  resolution: z.enum(["local", "background", "qwen", "inconclusive"]),
  reason: z.string().regex(/^[a-z_]{1,72}$/),
  canonical: AnalyzedEventSchema.nullable(),
  anchors: z.array(z.object({
    frameId: id, capturedAt: z.string().datetime({ offset: true }), sha256: revision,
  }).strict()).max(6),
  metrics,
}).strict().superRefine((input, ctx) => {
  const empty = input.canonical?.primaryEventType === "no_relevant_change";
  if ((input.resolution !== "inconclusive" && !input.canonical) ||
      (input.resolution === "background" && (!empty || input.metrics.coverage.gaps.length > 0)) ||
      (input.resolution !== "background" && empty) ||
      (input.resolution === "qwen" && (input.metrics.qwen !== "completed" || input.metrics.qwenCalls !== 1)) ||
      (input.canonical && (input.profileRevision === null || input.metrics.coverage.frames < 2))) {
    ctx.addIssue({ code: "custom", message: "inconsistent_evidence" });
  }
});
export type OrdinaryPublication = z.infer<typeof ordinaryPublication>;

const emptyUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0 };

export function prepareOrdinaryCheckpoint(input: OrdinaryPublication, context: FrozenEventAnalysisContext, receipt?:{organizationId:string;cameraId:string;startedAt:string}) {
  if (!input.canonical) return { event: null, checkpoint: null };
  if (input.profileRevision !== context.ordinaryProfileRevision) throw Error("ordinary_profile_mismatch");
  const profile = CameraProfileSchema.parse(context.cameraProfile);
  const base = normalizeAnalyzedEventZones(input.canonical, new Set(profile.zones.map(zone => zone.id)), profile.visualEntities);
  const normalized = receipt&&receipt.cameraId===profile.cameraId?qualifyLocalMarketEvent(base,{
    ...receipt,profile,frames:input.anchors,anchors:input.anchors,resolution:input.resolution,gaps:input.metrics.coverage.gaps,
  }):base;
  const event = input.resolution === "inconclusive" ? {
    ...normalized, requiresReview: true, reviewReasons: [...new Set([...normalized.reviewReasons, input.reason])],
  } : normalized;
  const model = input.resolution === "qwen" ? "yolox-qwen-local" : "yolox-tracker";
  const final = {
    event, model, provider: "monitoria_inference_local", responseId: `ordinary:${input.ingestionId}`,
    usage: emptyUsage, latencyMs: Math.round(input.metrics.processingMs),
  };
  const outcome: VisionPlanOutcome = {
    final, attempts: [{ ...final, role: "primary" }], escalated: input.resolution === "qwen", verified: false,
    routing: {
      version: "1.0", planCode: context.planCode, cameraMode: profile.intelligence.mode,
      sceneDensity: profile.intelligence.sceneDensity, preflightScore: 0, postflightScore: null,
      selectedRoute: input.resolution === "qwen" ? "balanced" : "deterministic",
      initialRoute: "deterministic", cappedByPlan: false,
      deterministicDisposition: input.resolution === "background" ? "ignore" : "none",
      verificationRequested: false, verificationLimitedByPlan: false, critical: false,
      reasons: [{ code: "ordinary_local", weight: 0, detail: input.reason }],
    },
  };
  const checkpoint = {
    schemaVersion: "monitoria-prepared-analysis/1",
    outcome, attempts: outcome.attempts,
    finalCost: { model, billableInputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0,
      inputCostUsd: 0, cachedInputCostUsd: 0, outputCostUsd: 0, totalCostUsd: 0,
      rates: { inputUsdPer1M: 0, cachedInputUsdPer1M: 0, outputUsdPer1M: 0 } },
  };
  return { event, checkpoint };
}


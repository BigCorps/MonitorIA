import { createHash } from "node:crypto";
import { z } from "zod";
import { AnalyzedEventSchema } from "@/src/contracts/analyzed-event";
import { estimateVisionCostBreakdown } from "./cost";
import type { VisionUsage } from "./types";

const uuid = z.string().uuid();
const smallId = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const checksum = z.string().regex(/^[0-9a-f]{64}$/);
const instant = z.string().datetime({ offset: true });
export const inferenceLunaReason = z.enum([
  "category_unqualified", "unavailable", "overload", "capacity_insufficient", "timeout", "invalid_response",
]);
const factCodes = z.enum([
  "presence", "line_crossing", "restricted_presence", "dwell", "outside_hours", "occupancy",
  "possible_queue", "visual_change",
]);
const evidenceRef = z.object({ requestId: smallId, frameId: smallId }).strict();
export const packetSchema = z.object({
  schemaVersion: z.literal("monitoria-luna-review/1"),
  organizationId: uuid, cameraId: uuid, eventId: uuid, eventRevision: z.number().int().min(1).max(2_147_483_647),
  idempotencyKey: checksum, reason: inferenceLunaReason, evidenceAnchors: z.array(evidenceRef).min(1).max(16),
  context: z.object({
    firstAt: instant, lastAt: instant,
    coverage: z.object({ mode: z.literal("sampled"), gaps: z.array(smallId).max(24) }).strict(),
    observedPeoplePeak: z.number().int().min(1).max(80).nullable(),
    observedVehiclesPeak: z.number().int().min(1).max(80).nullable(),
    visualCorroboration: z.record(smallId, z.object({
      tested: z.number().int().min(0).max(512), corroborated: z.number().int().min(0).max(512),
    }).strict()).refine(v => Object.keys(v).length <= 80 && Object.values(v).every(x => x.corroborated <= x.tested)),
    omittedFacts: z.number().int().min(0).max(10_240),
    facts: z.array(z.object({
      type: smallId, ruleCode: factCodes.nullable(), ruleId: smallId.nullable(), observedClass: smallId.nullable(),
      firstObservedAt: instant, lastObservedAt: instant, confidence: z.number().min(0).max(1),
      windowsWithSupport: z.number().int().min(1).max(128),
    }).strict()).max(80),
  }).strict(),
}).strict();

type Packet = z.infer<typeof packetSchema>;
export type LunaEvidenceRef = z.infer<typeof evidenceRef>;
type Scope = Readonly<{ organizationId: string; cameraId: string; eventId: string; analysisJobId: string;
  installationId: string; hostId: string; vmId: string | null }>;
export type TrustedLunaHandoff = Readonly<Scope & { mediaConsent: true;
  source: "live_agent"; publishedRevision: number; referenceOnly?: true; stillAuthorized: () => Promise<boolean> }>;
export type VerifiedLunaFrame = Readonly<LunaEvidenceRef & Pick<Scope, "organizationId" | "cameraId" | "eventId" | "analysisJobId"> & {
  capturedAt: string; expiresAt: string; sha256: string; jpeg: Uint8Array;
}>;
export type LunaReviewInput = Readonly<{ scope: Scope; packet: Packet; frames: VerifiedLunaFrame[]; referenceOnly?: true }>;
export type LunaCompletion = Readonly<{
  state: "completed" | "inconclusive" | "ambiguous" | "aborted";
  responseId: string | null; usage: VisionUsage | null; pricing: ReturnType<typeof estimateVisionCostBreakdown> | null;
  latencyMs: number | null; result: z.infer<typeof AnalyzedEventSchema> | null;
}>;
export type LunaProviderReply = Readonly<{
  responseId: string | null; usage: VisionUsage | null; latencyMs: number; result: unknown;
}>;
type ReservationInput = Scope & { revision: number; key: string; reason: Packet["reason"] };
export type LunaHandoffLedger = {
  reserve: (input: ReservationInput) => Promise<{ state: "duplicate" } | { state: "reserved"; attemptId: string }>;
  finish: (attemptId: string, completion: LunaCompletion) => Promise<void>;
};

const unsafeCoverage = new Set([
  "layout_changed", "unverified", "black", "stale", "resolution_insufficient",
  "resolution_changed", "reconnect", "sampling_gap", "capture_gap",
]);
const unavailableLocalWindows = new Set(["overload", "missing_window", "window_without_evidence"]);

export function inferenceLunaKey(scope: Pick<Scope, "organizationId" | "cameraId" | "eventId">) {
  return createHash("sha256").update([scope.organizationId, scope.cameraId, scope.eventId].join("\n")).digest("hex");
}

function sameScope(left: Pick<Scope, "organizationId" | "cameraId" | "eventId">,
                   right: Pick<Scope, "organizationId" | "cameraId" | "eventId">) {
  return left.organizationId === right.organizationId && left.cameraId === right.cameraId && left.eventId === right.eventId;
}

export function inferenceLunaIntent(reason: Packet["reason"]) {
  if (reason === "category_unqualified" || reason === "invalid_response") return "semantic" as const;
  if (reason === "overload" || reason === "capacity_insufficient" || reason === "timeout") return "capacity" as const;
  return "unavailability" as const;
}

export async function executeInferenceLunaHandoff(
  raw: unknown,
  trusted: TrustedLunaHandoff,
  io: {
    resolve: (refs: readonly LunaEvidenceRef[]) => Promise<readonly VerifiedLunaFrame[]>;
    ledger: LunaHandoffLedger;
    dispatch: (input: LunaReviewInput) => Promise<LunaProviderReply>;
    clock?: () => number;
  },
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  if (env.MONITORIA_INFERENCE_LUNA_ENABLED !== "1" ||
      !env.MONITORIA_INFERENCE_LUNA_ORGANIZATION_ID ||
      env.MONITORIA_INFERENCE_LUNA_ORGANIZATION_ID !== trusted.organizationId ||
      trusted.mediaConsent !== true || trusted.source !== "live_agent") {
    return { state: "disabled" } as const;
  }
  const parsed = packetSchema.safeParse(raw);
  if (!parsed.success || !sameScope(parsed.data, trusted) || parsed.data.eventRevision !== trusted.publishedRevision ||
      parsed.data.idempotencyKey !== inferenceLunaKey(trusted)) {
    return { state: "scope_rejected" } as const;
  }
  const packet = parsed.data;
  const referenceOnly = trusted.referenceOnly === true;
  if (referenceOnly && (env.MONITORIA_INFERENCE_HOMOLOG_ONLY !== "1" || env.VERCEL_ENV !== "preview" || env.MONITORIA_INFERENCE_SHARED_REFERENCE_LUNA !== "1" || packet.reason !== "category_unqualified" || packet.evidenceAnchors.length < 2 || packet.evidenceAnchors.length > 3)) return { state: "scope_rejected" } as const;
  const from = Date.parse(packet.context.firstAt), to = Date.parse(packet.context.lastAt);
  if (referenceOnly && packet.context.coverage.gaps.some(gap=>!["capture_gap","overload","static_or_repeated_frame","sampled"].includes(gap))) return { state: "evidence_review_required" } as const;
  if (to < from || packet.context.coverage.gaps.some(gap => (!referenceOnly || !["capture_gap","overload"].includes(gap)) && (unsafeCoverage.has(gap) ||
      (unavailableLocalWindows.has(gap) && inferenceLunaIntent(packet.reason) === "semantic"))) ||
      packet.context.facts.some(fact => Date.parse(fact.firstObservedAt) < from ||
        Date.parse(fact.lastObservedAt) > to || Date.parse(fact.firstObservedAt) > Date.parse(fact.lastObservedAt))) {
    return { state: "evidence_review_required" } as const;
  }
  const refKey = (ref: LunaEvidenceRef) => ref.requestId + "/" + ref.frameId;
  const requested = new Set(packet.evidenceAnchors.map(refKey));
  if (requested.size !== packet.evidenceAnchors.length) return { state: "evidence_review_required" } as const;
  if (!(await trusted.stillAuthorized())) return { state: "scope_rejected" } as const;
  const frames = await io.resolve(packet.evidenceAnchors);
  const now = (io.clock ?? Date.now)();
  if (frames.length !== requested.size || frames.some(frame =>
    !requested.delete(refKey(frame)) || !sameScope(frame, trusted) || frame.analysisJobId !== trusted.analysisJobId ||
    !instant.safeParse(frame.capturedAt).success || !instant.safeParse(frame.expiresAt).success ||
    Date.parse(frame.expiresAt) <= now || Date.parse(frame.capturedAt) < from || Date.parse(frame.capturedAt) > to ||
    frame.jpeg.length < 4 || frame.jpeg.length > 1_000_000 || frame.jpeg[0] !== 255 || frame.jpeg[1] !== 216 || frame.jpeg.at(-2) !== 255 ||
    frame.jpeg.at(-1) !== 217 || createHash("sha256").update(frame.jpeg).digest("hex") !== frame.sha256
  )) return { state: "evidence_review_required" } as const;

  const ordered = [...frames].sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
  // Exact repeats at a shared boundary carry no extra visual information.
  const unique = ordered.filter((frame, i) => !i || frame.capturedAt !== ordered[i - 1].capturedAt ||
    frame.sha256 !== ordered[i - 1].sha256);
  if (referenceOnly && unique.length<2) return { state: "evidence_review_required" } as const;
  if (unique.some((frame, i) => i > 0 && Date.parse(frame.capturedAt) === Date.parse(unique[i-1].capturedAt))) {
    return { state: "evidence_review_required" } as const;
  }
  if (!(await trusted.stillAuthorized())) return { state: "scope_rejected" } as const;
  const { stillAuthorized: _verify, mediaConsent: _consent, source: _source, publishedRevision: _revision, referenceOnly: _referenceOnly, ...scope } = trusted;
  const reservation = await io.ledger.reserve({ ...scope, revision: packet.eventRevision,
    key: packet.idempotencyKey, reason: packet.reason });
  if (reservation.state === "duplicate") return { state: "duplicate" } as const;

  const stillAllowed = await trusted.stillAuthorized().catch(() => false);
  if (!stillAllowed || unique.some(frame => Date.parse(frame.expiresAt) <= (io.clock ?? Date.now)())) {
    await io.ledger.finish(reservation.attemptId, {
      state: "aborted", result: null, responseId: null, latencyMs: null, usage: null, pricing: null,
    });
    return { state: "aborted" } as const;
  }

  let result: LunaCompletion;
  try {
    const reply = await io.dispatch({ scope, packet, frames: unique, ...(referenceOnly ? {referenceOnly: true as const} : {}) });
    const validated = AnalyzedEventSchema.safeParse(reply.result);
    result = {
      state: validated.success && reply.responseId ? "completed" : reply.responseId ? "inconclusive" : "ambiguous",
      result: validated.success && reply.responseId ? (referenceOnly ? {...validated.data, requiresReview:true, reviewReasons:[...new Set([...validated.data.reviewReasons,"reference_frames_only","same_recording_validation_pending"])]} : validated.data) : null,
      responseId: reply.responseId, usage: reply.usage, latencyMs: reply.latencyMs,
      pricing: reply.usage ? estimateVisionCostBreakdown("gpt-6-luna", reply.usage) : null,
    };
  } catch {
    // The provider may have received the request even when no receipt is available.
    // Never schedule a second dispatch automatically for this event.
    result = { state: "ambiguous", result: null, responseId: null, latencyMs: null, usage: null, pricing: null };
  }
  await io.ledger.finish(reservation.attemptId, result);
  return { ...result, eventId: scope.eventId, eventRevision: packet.eventRevision };
}

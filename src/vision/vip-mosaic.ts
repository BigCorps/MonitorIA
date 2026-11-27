import { z } from "zod";
import { AnalyzedEventSchema, AnalyzedEventTransportSchema } from "../contracts/analyzed-event";
import type { VisionUsage } from "./types";

export const mosaicBatchSizes = [4, 6, 8, 12, 16, 24] as const;
type BatchSize = (typeof mosaicBatchSizes)[number];

type Candidate = {
  organizationId: string;
  groupId: string;
  cameraId: string;
  eventId: string;
  frames: { mediaRef: string; capturedAtMs: number; bytes: number }[];
};

type Scope = {
  organizationId: string;
  groupId: string;
  cameraIds: ReadonlySet<string>;
};

type Plan = { maximumCameras: BatchSize; maximumFrames: number; maximumBytes: number };

export function planMosaicVisionBatches(scope: Scope, candidates: readonly Candidate[], plan: Plan) {
  if (!mosaicBatchSizes.includes(plan.maximumCameras) || !Number.isSafeInteger(plan.maximumFrames) || plan.maximumFrames < 1 ||
      !Number.isSafeInteger(plan.maximumBytes) || plan.maximumBytes < 1 || candidates.length > 24) {
    throw new Error("mosaic_analysis_invalid_limit");
  }

  const cameras = new Set<string>();
  const events = new Set<string>();
  const mediaRefs = new Set<string>();
  const groups: Candidate[][] = [];
  let batch: Candidate[] = [];
  let frames = 0;
  let bytes = 0;
  for (const candidate of candidates) {
    if (candidate.organizationId !== scope.organizationId || candidate.groupId !== scope.groupId ||
        !scope.cameraIds.has(candidate.cameraId) || !candidate.eventId || cameras.has(candidate.cameraId) ||
        events.has(candidate.eventId)) throw new Error("mosaic_analysis_candidate_outside_scope");

    let lastFrame = -1;
    let size = 0;
    for (const frame of candidate.frames) {
      if (!frame.mediaRef || mediaRefs.has(frame.mediaRef) || !Number.isSafeInteger(frame.capturedAtMs) ||
          frame.capturedAtMs <= lastFrame || !Number.isSafeInteger(frame.bytes) || frame.bytes <= 0) {
        throw new Error("mosaic_analysis_invalid_evidence");
      }
      mediaRefs.add(frame.mediaRef);
      size += frame.bytes;
      lastFrame = frame.capturedAtMs;
    }
    const count = candidate.frames.length;
    if (count < 1 || count > plan.maximumFrames || !Number.isSafeInteger(size) || size > plan.maximumBytes) {
      throw new Error("mosaic_analysis_candidate_over_budget");
    }

    if (batch.length === plan.maximumCameras || frames + count > plan.maximumFrames || bytes + size > plan.maximumBytes) {
      groups.push(batch);
      batch = [];
      frames = 0;
      bytes = 0;
    }
    cameras.add(candidate.cameraId);
    events.add(candidate.eventId);
    batch.push(candidate);
    frames += count;
    bytes += size;
  }
  if (batch.length) groups.push(batch);

  return groups.map((group) => group.map((candidate, index) => ({
    ...candidate,
    slot: `C${String(index + 1).padStart(2, "0")}`,
  })));
}

export type MosaicVisionBatch = ReturnType<typeof planMosaicVisionBatches>[number];

export const MosaicVisionResponseSchema = z.object({
  cameras: z.array(z.object({
    slot: z.string().regex(/^C(?:0[1-9]|1[0-9]|2[0-4])$/),
    event: AnalyzedEventTransportSchema,
  }).strict()).min(1).max(24),
}).strict();

export function validateMosaicVisionResponse(batch: MosaicVisionBatch, payload: unknown) {
  const response = MosaicVisionResponseSchema.parse(payload);
  const bySlot = new Map(response.cameras.map(({ slot, event }) => [slot, event]));
  if (bySlot.size !== response.cameras.length || bySlot.size !== batch.length) {
    throw new Error("mosaic_analysis_incomplete_response");
  }
  return batch.map(({ cameraId, eventId, slot }) => {
    const event = bySlot.get(slot);
    if (!event) throw new Error("mosaic_analysis_unexpected_slot");
    return { cameraId, eventId, event: AnalyzedEventSchema.parse(event) };
  });
}

export type MosaicVisionReceipt = {
  organizationId: string;
  groupId: string;
  callId: string;
  providerResponseId?: string;
  provider: string;
  model: string;
  latencyMs: number;
  usage: VisionUsage | null;
  /** An actual billed amount, when returned by the provider. */
  measuredCostMicrosUsd: number | null;
};

/** The receipt represents the charge. The allocations only explain its distribution. */
export function allocateMosaicVisionCost(batch: MosaicVisionBatch, receipt: MosaicVisionReceipt) {
  if (!batch.length || !receipt.callId || batch.some((candidate) =>
    candidate.organizationId !== receipt.organizationId || candidate.groupId !== receipt.groupId)) {
    throw new Error("mosaic_analysis_receipt_outside_scope");
  }
  const amount = receipt.measuredCostMicrosUsd;
  if (amount !== null && (!Number.isSafeInteger(amount) || amount < 0)) throw new Error("mosaic_analysis_invalid_cost");
  const sorted = [...batch].sort((a, b) => a.cameraId.localeCompare(b.cameraId));
  return {
    receipt,
    allocations: sorted.map(({ cameraId, eventId }, i) => ({
      cameraId,
      eventId,
      attributedCostMicrosUsd: amount === null ? null :
        Math.floor(amount / sorted.length) + (i < amount % sorted.length ? 1 : 0),
    })),
  };
}

/** Provider and persistence adapters are installed by the authorized worker.
 * A timeout or malformed reply leaves the reservation in place for review.
 */
export async function executeMosaicVisionBatch(input: {
  batch: MosaicVisionBatch;
  callId: string;
  reserve: (callId: string, batch: MosaicVisionBatch) => Promise<boolean>;
  prepare: (batch: MosaicVisionBatch) => Promise<() => Promise<{ payload: unknown; receipt: MosaicVisionReceipt }>>;
  recordReceipt: (result: ReturnType<typeof allocateMosaicVisionCost>) => Promise<void>;
  recordResults: (callId: string, results: ReturnType<typeof validateMosaicVisionResponse>) => Promise<void>;
}) {
  const batch = structuredClone(input.batch);
  if (!batch.length || !input.callId) throw new Error("mosaic_analysis_empty_dispatch");
  const invokeOnce = await input.prepare(structuredClone(batch));
  if (!await input.reserve(input.callId, structuredClone(batch))) return "not_reserved";
  const { payload, receipt } = await invokeOnce();
  if (receipt.callId !== input.callId) throw new Error("mosaic_analysis_unexpected_receipt");
  await input.recordReceipt(allocateMosaicVisionCost(batch, receipt));
  await input.recordResults(input.callId, validateMosaicVisionResponse(batch, payload));
  return "completed";
}

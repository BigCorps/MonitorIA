import { z } from "zod";
import { sha256Hex, verifyInstallationSignature } from "./agent-installation-proof";
import { decodeInstallationProofHeader, INSTALLATION_PROOF_HEADER, type RegisteredInstallationKey } from "./agent-proof-request";
import { readVipMosaicBody } from "./vip-mosaic-pairing";
import { executeMosaicVisionBatch, planMosaicVisionBatches } from "../vision/vip-mosaic";
import { bindMosaicVisionLedger } from "../vision/vip-mosaic-ledger";
import { createMosaicVisionPreparer } from "../vision/vip-mosaic-provider";

export const VIP_MOSAIC_EVIDENCE_PATH = "/api/agent/vip-mosaic/evidence";
export const VIP_MOSAIC_EVIDENCE_MAX_REQUEST = 3_000_000;
const MAX_JPEG = 512 * 1024;
const MAX_IMAGES_BYTES = 2 * 1024 * 1024;
const id = z.string().uuid().refine((value) => value === value.toLowerCase());
const submission = z.object({
  batchId: id,
  groupId: id,
  revision: id,
  events: z.array(z.object({
    eventId: id,
    cameraId: id,
    startsAtMs: z.number().int().positive(),
    endsAtMs: z.number().int().positive(),
    frames: z.array(z.object({
      capturedAtMs: z.number().int().min(1),
      imageBase64: z.string().min(8).max(Math.ceil(MAX_JPEG / 3) * 4),
    }).strict()).min(1).max(3),
  }).strict()).min(1).max(12),
}).strict();

type Backend = {
  key: (agentId: string) => Promise<RegisteredInstallationKey | null>;
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
  reserveMicrosUsd: number;
  prepare?: typeof createMosaicVisionPreparer;
  clock?: () => number;
};

function parseEvidence(body: Buffer, now: number) {
  const value = submission.parse(JSON.parse(body.toString("utf8")));
  const media = new Map<string, { bytes: Buffer; cameraId: string; eventId: string }>();
  let totalBytes = 0;
  let frameCount = 0;
  const events = new Set<string>();
  const cameras = new Set<string>();
  const candidates = value.events.map(({ cameraId, eventId, startsAtMs, endsAtMs, frames }) => {
    if (endsAtMs <= startsAtMs || endsAtMs > now + 90_000 || endsAtMs - startsAtMs > 310_000) throw new Error("event_window");
    if (events.has(eventId) || cameras.has(cameraId)) throw new Error("duplicate");
    events.add(eventId);
    cameras.add(cameraId);
    let lastFrame = 0;
    return { cameraId, eventId, startsAtMs, endsAtMs, frames: frames.map(({ capturedAtMs, imageBase64 }, index) => {
      if (capturedAtMs <= lastFrame || capturedAtMs < startsAtMs || capturedAtMs > endsAtMs) throw new Error("timestamp");
      lastFrame = capturedAtMs;
      const bytes = Buffer.from(imageBase64, "base64");
      if (bytes.length < 4 || bytes.length > MAX_JPEG || bytes.toString("base64") !== imageBase64 ||
          bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) throw new Error("image");
      totalBytes += bytes.length;
      if (totalBytes > MAX_IMAGES_BYTES || ++frameCount > 24) throw new Error("limit");
      const sha256 = sha256Hex(bytes);
      const mediaRef = eventId + ":" + index + ":" + sha256;
      media.set(mediaRef, { bytes, eventId, cameraId });
      return { capturedAtMs, mediaRef, bytes: bytes.length, sha256 };
    }) };
  });
  return { batchId: value.batchId, groupId: value.groupId, revision: value.revision, candidates, media };
}

export async function receiveVipMosaicEvidence(request: Request, backend: Backend) {
  const reply = (status: number, payload: object) => Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
  const url = new URL(request.url);
  const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
  if (request.method !== "POST" || url.pathname !== VIP_MOSAIC_EVIDENCE_PATH || url.search ||
      !proof || !z.string().uuid().safeParse(proof.agentId).success) return reply(401, { ok: false });
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > VIP_MOSAIC_EVIDENCE_MAX_REQUEST)) {
    return reply(413, { ok: false });
  }
  const now = backend.clock?.() ?? Date.now();
  try {
    const key = await backend.key(proof.agentId);
    const body = key && await readVipMosaicBody(request, VIP_MOSAIC_EVIDENCE_MAX_REQUEST);
    if (!key || !body || !verifyInstallationSignature({
      publicKeyPem: key.publicKeyPem, expectedAgentId: key.agentId, expectedKeyId: key.keyId, method: "POST",
      pathAndQuery: VIP_MOSAIC_EVIDENCE_PATH, body, proof, nowMs: now,
    })) return reply(401, { ok: false });

    let parsed;
    try { parsed = parseEvidence(body, now); }
    catch { return reply(400, { ok: false }); }
    const { batchId, groupId, revision, candidates, media } = parsed;
    const staged = await backend.rpc("stage_vip_mosaic_submission_with_frames", {
      p_agent_id: proof.agentId, p_key_id: proof.keyId, p_nonce: proof.nonce, p_timestamp_ms: proof.timestampMs,
      p_id: batchId, p_group_id: groupId, p_revision: revision, p_request_sha256: proof.bodySha256,
      p_event_ids: candidates.map(({ eventId }) => eventId), p_camera_ids: candidates.map(({ cameraId }) => cameraId),
      p_started_ats: candidates.map(({ startsAtMs }) => new Date(startsAtMs).toISOString()),
      p_ended_ats: candidates.map(({ endsAtMs }) => new Date(endsAtMs).toISOString()),
      p_frames: candidates.map(({ eventId, frames }) => ({ eventId, frames: frames.map(({ capturedAtMs, bytes, sha256 }) => ({
        capturedAt: new Date(capturedAtMs).toISOString(), sha256, bytes,
      })) })),
    });
    if (staged.error) return reply(503, { ok: false });
    if (!staged.data) return reply(403, { ok: false });
    const state = staged.data as { state: string; organizationId?: string };
    if (state.state === "completed") return reply(200, { ok: true, batchId, state: "analyzed" });
    if (state.state === "awaiting_result" || state.state === "needs_review") {
      return reply(202, { ok: true, batchId, state: state.state });
    }
    if (state.state === "limit") return reply(429, { ok: false });
    if (state.state === "conflict") return reply(409, { ok: false });
    if (state.state !== "ready" || !state.organizationId) return reply(503, { ok: false });

    const organizationId = state.organizationId;
    const cameraIds = new Set(candidates.map(({ cameraId }) => cameraId));
    const [batch] = planMosaicVisionBatches({ organizationId, groupId, cameraIds },
      candidates.map((item) => ({ ...item, organizationId, groupId })),
      { maximumCameras: 12, maximumFrames: 24, maximumBytes: MAX_IMAGES_BYTES });
    if (!batch || batch.length !== candidates.length) return reply(400, { ok: false });
    const ledger = bindMosaicVisionLedger(backend, {
      organizationId, groupId, installationId: proof.agentId, revision, reserveMicrosUsd: backend.reserveMicrosUsd,
    });
    const prepare = (backend.prepare ?? createMosaicVisionPreparer)({
      callId: batchId, signal: request.signal,
      async loadEvidence({ organizationId: scopeOrg, groupId: scopeGroup, cameraId, eventId, mediaRef, expectedBytes }) {
        const item = media.get(mediaRef);
        if (!item || scopeOrg !== organizationId || scopeGroup !== groupId || item.cameraId !== cameraId ||
            item.eventId !== eventId || item.bytes.length !== expectedBytes) throw new Error("mosaic_evidence_not_in_scope");
        return item.bytes;
      },
    });

    let receipt: Parameters<typeof ledger.recordReceipt>[0] | undefined;
    try {
      const result = await executeMosaicVisionBatch({
        batch, callId: batchId,
        async prepare(items) {
          const invoke = await prepare(items);
          return () => { request.signal.throwIfAborted(); return invoke(); };
        },
        async reserve(callId, items) {
          request.signal.throwIfAborted();
          const reserved = await backend.rpc("reserve_vip_mosaic_submission", {
            p_id: callId, p_organization_id: organizationId, p_group_id: groupId, p_agent_id: proof.agentId,
            p_revision: revision, p_key_id: proof.keyId, p_camera_ids: items.map(({ cameraId }) => cameraId),
            p_reserved_usd: backend.reserveMicrosUsd / 1_000_000,
          });
          if (reserved.error) throw new Error("mosaic_evidence_reserve_failed");
          return reserved.data === true;
        },
        recordReceipt: async (entry) => { receipt = entry; },
        async recordResults(id, results) {
          request.signal.throwIfAborted();
          if (!receipt?.receipt.providerResponseId) throw new Error("mosaic_evidence_missing_receipt");
          const { provider, model, providerResponseId, usage, latencyMs, measuredCostMicrosUsd } = receipt.receipt;
          const result = await backend.rpc("finish_vip_mosaic_submission", {
            p_id: id, p_organization_id: organizationId, p_results: results, p_provider: provider, p_model: model,
            p_response: providerResponseId, p_input: usage?.inputTokens ?? 0, p_cached: usage?.cachedInputTokens ?? 0,
            p_output: usage?.outputTokens ?? 0, p_reasoning: usage?.reasoningTokens ?? 0, p_latency_ms: latencyMs,
            p_actual_usd: measuredCostMicrosUsd === null ? null : measuredCostMicrosUsd / 1_000_000,
          });
          if (result.error || result.data !== true) throw new Error("mosaic_evidence_commit_failed");
        },
      });
      return result === "completed"
        ? reply(200, { ok: true, batchId, state: "analyzed" })
        : reply(202, { ok: true, batchId, state: "deferred" });
    } catch {
      // Preserve a receipt for a billed but invalid reply. Reservation always
      // blocks another provider call with this batch even if the outcome is unknown.
      if (receipt) await ledger.recordReceipt(receipt);
      return reply(503, { ok: false });
    }
  } catch {
    return reply(503, { ok: false });
  }
}

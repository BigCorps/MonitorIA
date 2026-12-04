import { mosaicTimingStages } from "../../agent/src/vip-mosaic/performance";
import { z } from "zod";
import { verifyInstallationSignature } from "./agent-installation-proof";
import { decodeInstallationProofHeader, INSTALLATION_PROOF_HEADER, type RegisteredInstallationKey } from "./agent-proof-request";
import { readVipMosaicBody } from "./vip-mosaic-pairing";

export const VIP_MOSAIC_DIAGNOSTICS_PATH = "/api/agent/vip-mosaic/diagnostics";
const count = z.number().int().nonnegative().safe();
const id = z.string().uuid();
const tileReason = z.enum(["label_conflict", "competing_source", "ambiguous_source", "reference_distance", "insufficient_texture"]);
const distance = z.number().nonnegative().finite().nullable();
const diagnosticReport = z.object({
  version: z.enum(["1.0.0-rc.4", "1.0.0-rc.5", "1.0.0-rc.6", "1.0.0-rc.7", "1.0.0-rc.8"]), groupId: id, revision: id,
  observing: z.boolean(), revoked: z.boolean(), reconfirm: z.boolean(),
  suspensionReason: z.enum(["geometry", "administrative_screen", "all_tiles_uncertain"]).optional(),
  tileSuspensionReasons: z.record(id, tileReason).optional(),
  tileMetrics: z.record(id, z.object({
    anchorDistance: distance, competitorDistance: distance, temporalDistance: distance,
    consecutiveUnverified: count, reason: tileReason.nullable(),
  }).strict()).optional(),
  resolutions: z.record(id, z.object({ width: z.number().int().min(2).max(3840), height: z.number().int().min(2).max(2160) }).strict()).optional(),
  timings: z.record(z.enum(mosaicTimingStages), z.object({ count: z.number().int().min(1).max(64), p95Ms: z.number().int().min(0).max(300_000) }).strict()).optional(),
  gpu: z.enum(["hardware", "warp", "unknown"]),
  received: count, processed: count, dropped: count,
  lastFrameAgeMs: count.nullable(), segmentsStarted: count, segmentsCompleted: count,
  quietSegments: count, clipsRendered: count,
  segmentsDiscarded: z.object({ unavailable: count, gap: count, processing: count, backlog: count }).strict(),
  cameraSamples: z.array(z.object({ cameraId: id,
    status: z.enum(["available", "black", "stale", "unverified", "layout_changed"]),
    motionPercent: z.number().min(0).max(100),
  }).strict()).max(64),
  pendingBatches: count, requestsFailed: count, eventsDelivered: count,
  lastDeliveredAtMs: count.nullable(), residentBytes: count, cpuMicroseconds: count,
  freeDiskBytes: count.nullable(), processingFailed: z.boolean(), deliveryFailed: z.boolean(),
  authorizationIssue: z.enum(["denied", "expired", "group_changed", "backend_unavailable"]).optional(),
}).strict();

type Report = z.infer<typeof diagnosticReport>;
type Backend = {
  key: (agentId: string) => Promise<RegisteredInstallationKey | null>;
  authorize: (proof: { agentId: string; keyId: string; nonce: string; timestampMs: number }, groupId: string, revision: string) =>
    Promise<{ organizationId: string; cameraIds: string[] } | null>;
  record: (organizationId: string, report: Report) => PromiseLike<boolean>;
};

export async function receiveVipMosaicDiagnostics(request: Request, backend: Backend) {
  const reply = (status: number) => Response.json({ ok: status === 200 }, { status, headers: { "Cache-Control": "no-store" } });
  const url = new URL(request.url);
  const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
  if (request.method !== "POST" || url.pathname !== VIP_MOSAIC_DIAGNOSTICS_PATH || url.search ||
      !proof || !id.safeParse(proof.agentId).success) return reply(401);
  try {
    const key = await backend.key(proof.agentId);
    if (!key) return reply(401);
    const body = await readVipMosaicBody(request, 40_960);
    if (!body) return reply(413);
    if (!verifyInstallationSignature({
      publicKeyPem: key.publicKeyPem, expectedAgentId: key.agentId, expectedKeyId: key.keyId,
      method: "POST", pathAndQuery: url.pathname, body, proof, nowMs: Date.now(),
    })) return reply(401);
    const report = diagnosticReport.safeParse(JSON.parse(body.toString("utf8")));
    if (!report.success || new Set(report.data.cameraSamples.map(({ cameraId }) => cameraId)).size !== report.data.cameraSamples.length) return reply(400);
    const scope = await backend.authorize(proof, report.data.groupId, report.data.revision);
    if (!scope || [...report.data.cameraSamples.map(({ cameraId }) => cameraId),
      ...Object.keys(report.data.tileSuspensionReasons ?? {}), ...Object.keys(report.data.tileMetrics ?? {}), ...Object.keys(report.data.resolutions ?? {})]
      .some((cameraId) => !scope.cameraIds.includes(cameraId))) return reply(403);
    return reply(await backend.record(scope.organizationId, report.data) ? 200 : 503);
  } catch {
    return reply(503);
  }
}

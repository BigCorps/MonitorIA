import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { startupIssues, VIP_MOSAIC_SETUP_PATH } from "../../agent/src/vip-mosaic/setup-contract";
import { verifyInstallationSignature } from "./agent-installation-proof";
import { decodeInstallationProofHeader, INSTALLATION_PROOF_HEADER, type RegisteredInstallationKey } from "./agent-proof-request";
import { readVipMosaicBody } from "./vip-mosaic-pairing";

const n = z.number().int().nonnegative().safe();
const id = z.string().uuid();
const report = z.object({
  version: z.enum(["1.0.0-rc.7", "1.0.0-rc.8"]), source: id,
  capture: z.enum(["available", "waiting", "unavailable"]),
  captureIssue: z.enum(["no_authorized_image", "capture_interrupted", "window_unavailable", "window_minimized", "session_locked", "window_closed", "geometry_changed", "capture_timeout", "capture_protocol", "capture_frame_gap"]).nullable(),
  delivery: z.enum(["idle", "encoding", "capture_changed", "image_too_large", "sending", "received", "not_authorized", "encoding_failed", "rejected", "retrying"]),
  gpu: z.enum(["unknown", "hardware", "warp"]),
  lastImageAtMs: n.nullable(), lastInterruptionAtMs: n.nullable(), recovery: z.boolean(),
  operationalAuthorization: z.enum(["unknown", "allowed", "unavailable"]),
  startupIssue: z.enum(startupIssues).nullable(),
  requestedRevision: id.nullable(), appliedRevision: id.nullable(), configurationRevision: id.nullable().optional(),
  framesReceived: n, framesProcessed: n, framesDropped: n, segmentsStarted: n, segmentsCompleted: n,
  clipsRendered: n, pendingBatches: n, eventsDelivered: n, lastDeliveryAtMs: n.nullable(),
  errors: n, cpuMicroseconds: n, residentBytes: n, freeDiskBytes: n.nullable(),
}).strict();
const preview = z.object({
  id, source: id, requestId: id.nullable(), capturedAtMs: n,
  jpeg: z.string().min(8).max(349528), sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
type Args = {
  p_agent: string; p_key: string; p_nonce: string; p_timestamp: number;
  p_report: z.infer<typeof report> | null; p_preview: z.infer<typeof preview> | null;
};

export async function receiveVipMosaicSetup(request: Request, backend: {
  key(agentId: string): Promise<RegisteredInstallationKey | null>;
  exchange(args: Args): PromiseLike<{ data: unknown; error: unknown }>;
  policy?(agentId: string): PromiseLike<{ data: unknown; error: unknown }>;
}) {
  const reply = (status: number, data: unknown = { ok: false }) =>
    Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
  const url = new URL(request.url);
  const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
  if (request.method !== "POST" || url.pathname !== VIP_MOSAIC_SETUP_PATH || url.search ||
    !proof || !id.safeParse(proof.agentId).success) return reply(401);
  try {
    const key = await backend.key(proof.agentId);
    const bytes = key && await readVipMosaicBody(request, 352_000);
    if (!key || !bytes || !verifyInstallationSignature({
      expectedAgentId: key.agentId, expectedKeyId: key.keyId, publicKeyPem: key.publicKeyPem,
      method: "POST", pathAndQuery: url.pathname, body: bytes, proof,
    })) return reply(401);
    let input: unknown;
    try { input = JSON.parse(bytes.toString("utf8")); } catch { return reply(400); }
    const parsed = z.union([z.object({ report }).strict(), z.object({ preview }).strict()]).safeParse(input);
    if (!parsed.success) return reply(400);
    const metrics = "report" in parsed.data ? parsed.data.report : null;
    const image = "preview" in parsed.data ? parsed.data.preview : null;
    if (image) {
      const jpeg = Buffer.from(image.jpeg, "base64");
      if (jpeg.length > 256 * 1024 || jpeg.toString("base64") !== image.jpeg ||
        createHash("sha256").update(jpeg).digest("hex") !== image.sha256) return reply(400);
      try {
        const reader = sharp(jpeg, { limitInputPixels: 960 * 540, failOn: "warning" });
        const meta = await reader.metadata();
        if (meta.format !== "jpeg" || !meta.width || !meta.height || meta.width > 960 || meta.height > 540) return reply(400);
        await reader.raw().toBuffer();
      } catch { return reply(400); }
    }
    const result = await backend.exchange({ p_agent: proof.agentId, p_key: proof.keyId, p_nonce: proof.nonce,
      p_timestamp: proof.timestampMs, p_report: metrics, p_preview: image });
    if (result.error) return reply(503);
    if (!result.data || (result.data as { denied?: boolean }).denied) return reply(403);
    const policy = metrics && backend.policy ? await backend.policy(proof.agentId) : null;
    return reply(200, { ...result.data as object, ...(policy && !policy.error ? { policy: policy.data } : {}), ok: true });
  } catch { return reply(503); }
}

export async function serveVipMosaicSetup(request: Request, backend: {
  session(): Promise<{ organizationId: string; role: string } | null>;
  read(args: { p_agent: string; p_org: string; p_request: boolean; p_image: boolean }):
    PromiseLike<{ data: { jpeg?: string; previewId?: string; requested?: boolean } | null; error: unknown }>;
}) {
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  const url = new URL(request.url);
  const agentId = url.searchParams.get("installation");
  const image = url.searchParams.get("image") === "1";
  const previewId = url.searchParams.get("preview");
  const refresh = request.method === "POST";
  if (!id.safeParse(agentId).success || (previewId !== null && (!image || !id.safeParse(previewId).success)) || (request.method !== "GET" && !refresh) ||
    (refresh && (image || request.headers.get("origin") !== url.origin))) {
    return new Response(null, { status: 400, headers });
  }
  const session = await backend.session();
  if (!session || !["owner", "admin"].includes(session.role)) return new Response(null, { status: 403, headers });
  const result = await backend.read({ p_agent: agentId!, p_org: session.organizationId, p_request: refresh, p_image: image });
  if (result.error) return new Response(null, { status: 503, headers });
  if (!result.data) return new Response(null, { status: 404, headers });
  if (image) {
    if (!result.data.jpeg || (previewId !== null && previewId !== result.data.previewId)) return new Response(null, { status: 404, headers });
    return new Response(Buffer.from(result.data.jpeg, "base64"), {
      headers: { ...headers, "Content-Type": "image/jpeg", "X-MonitorIA-Preview": result.data.previewId ?? "" },
    });
  }
  return Response.json(result.data, { status: refresh && !result.data.requested ? 429 : 200, headers });
}

import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { AnalyzedEventSchema } from "../contracts/analyzed-event";
import { decodeInstallationProofHeader, INSTALLATION_PROOF_HEADER, type RegisteredInstallationKey } from "./agent-proof-request";
import { verifyInstallationSignature } from "./agent-installation-proof";
import { normalizeAnalyzedEventZones } from "./event-analysis";
import { sanitizePostgresJson } from "./postgres-safe-json";
import { readVipMosaicBody } from "./vip-mosaic-pairing";

export const VIP_MOSAIC_PUBLICATION_PATH = "/api/agent/vip-mosaic/publication";
const uuid = z.string().uuid().refine((value) => value === value.toLowerCase());
const label = z.enum(["start", "peak", "end", "clip"]);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const maxClip = 100 * 1024 * 1024;
const maxJpeg = 2 * 1024 * 1024;
const manifestItem = z.object({
  label,
  bytes: z.number().int().positive().max(maxClip),
  sha256,
  capturedAt: z.string().datetime(),
}).strict().refine((item) => item.label === "clip" || item.bytes <= maxJpeg);
const requestScope = { batchId: uuid, eventId: uuid };
const deliveryRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prepare"), ...requestScope, manifest: z.array(manifestItem).min(2).max(4) }).strict(),
  z.object({ action: z.literal("confirm"), ...requestScope }).strict(),
]);
const assetSchema = z.object({
  id: uuid,
  label,
  bucket: z.enum(["event-keyframes", "event-clips"]),
  path: z.string().min(1).max(400),
  bytes: z.number().int().positive().max(maxClip),
  sha256,
  mime: z.enum(["image/jpeg", "video/mp4"]),
}).strict().refine((asset) => asset.label === "clip"
  ? asset.bucket === "event-clips" && asset.mime === "video/mp4"
  : asset.bucket === "event-keyframes" && asset.mime === "image/jpeg" && asset.bytes <= maxJpeg);

type Asset = z.infer<typeof assetSchema>;
type Backend = {
  key: (agentId: string) => Promise<RegisteredInstallationKey | null>;
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
  /** Null means the immutable object has already been uploaded. */
  ticket: (asset: Asset) => Promise<string | null>;
  openAsset: (asset: Asset, signal: AbortSignal) => Promise<Response>;
};

/** Verify the top-level ISO BMFF structure of the renderer output while hashing
 * the full object. Playback/duration validation remains in the native renderer. */
class Mp4Boxes {
  private readonly header = Buffer.allocUnsafe(8);
  private used = 0;
  private remaining = 0;
  private seen = new Set<string>();
  private consumed = 0;
  private metadata: Buffer | undefined;
  private readingMetadata = false;
  private metadataOffset = 0;

  push(chunk: Uint8Array) {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.remaining) {
        const amount = Math.min(chunk.length - offset, this.remaining);
        if (this.readingMetadata && this.metadata) {
          this.metadata.set(chunk.subarray(offset, offset + amount), this.metadataOffset);
          this.metadataOffset += amount;
        }
        this.remaining -= amount;
        this.consumed += amount;
        offset += amount;
        continue;
      }
      const amount = Math.min(8 - this.used, chunk.length - offset);
      this.header.set(chunk.subarray(offset, offset + amount), this.used);
      this.used += amount;
      offset += amount;
      if (this.used !== 8) continue;
      this.used = 0;
      const size = this.header.readUInt32BE();
      const type = this.header.toString("ascii", 4, 8);
      if (size < 8 || size > maxClip || (!this.consumed && type !== "ftyp") ||
          (type === "ftyp" && (this.consumed !== 0 || size < 16))) throw new Error("invalid_vip_mp4");
      if (type === "moov" || type === "mdat") {
        if (size <= 8 || this.seen.has(type)) throw new Error("invalid_vip_mp4");
        this.seen.add(type);
      }
      this.readingMetadata = type === "moov";
      if (this.readingMetadata) {
        if (size > 2 * 1024 * 1024) throw new Error("invalid_vip_mp4_metadata");
        this.metadata = Buffer.alloc(size - 8);
      }
      this.consumed += 8;
      this.remaining = size - 8;
    }
  }

  private boxes(data: Buffer, type: string) {
    const found: Buffer[] = [];
    for (let offset = 0; offset < data.length;) {
      if (offset + 8 > data.length) throw new Error("invalid_vip_mp4_metadata");
      const size = data.readUInt32BE(offset);
      if (size < 8 || offset + size > data.length) throw new Error("invalid_vip_mp4_metadata");
      if (data.toString("ascii", offset + 4, offset + 8) === type) found.push(data.subarray(offset + 8, offset + size));
      offset += size;
    }
    return found;
  }

  complete(expectedSeconds: number) {
    if (!this.metadata || !this.seen.has("mdat") || this.remaining || this.used) return false;
    const tracks = this.boxes(this.metadata, "trak");
    const [movie] = this.boxes(this.metadata, "mvhd");
    if (tracks.length !== 1 || !movie || movie.length < 20) return false;
    const [media] = this.boxes(tracks[0]!, "mdia");
    const handler = media && this.boxes(media, "hdlr")[0];
    const samples = media && this.boxes(media, "minf")[0];
    const sampleTable = samples && this.boxes(samples, "stbl")[0];
    const sizes = sampleTable && this.boxes(sampleTable, "stsz")[0];
    if (!handler || handler.toString("ascii", 8, 12) !== "vide" ||
        !sizes || sizes.length < 12 || !sizes.readUInt32BE(8)) return false;
    const version = movie[0];
    if (version !== 0 && (version !== 1 || movie.length < 32)) return false;
    const scale = movie.readUInt32BE(version === 1 ? 20 : 12);
    const units = version === 1 ? Number(movie.readBigUInt64BE(24)) : movie.readUInt32BE(16);
    const seconds = units / scale;
    const tolerance = Math.max(0.5, expectedSeconds * 0.1);
    return scale > 0 && Number.isFinite(seconds) && seconds > 0 && Math.abs(seconds - expectedSeconds) <= tolerance;
  }

}

class FingerprintMismatch extends Error {
  constructor(readonly assetId: string) {
    super("vip_media_fingerprint_mismatch");
  }
}

async function verifyAsset(asset: Asset, backend: Backend, cancel: AbortSignal, expectedSeconds: number) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(45_000)]);
  const response = await backend.openAsset(asset, signal);
  if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== asset.mime) {
    await response.body?.cancel();
    throw new Error("vip_media_not_available");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("vip_media_not_available");
  const hash = createHash("sha256");
  const mp4 = asset.label === "clip" ? new Mp4Boxes() : undefined;
  const jpeg: Uint8Array[] = [];
  let bytes = 0;
  let invalidContainer = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > asset.bytes) throw new FingerprintMismatch(asset.id);
      hash.update(value);
      if (!mp4) jpeg.push(value);
      else if (!invalidContainer) {
        try { mp4.push(value); } catch { invalidContainer = true; }
      }
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (bytes !== asset.bytes || hash.digest("hex") !== asset.sha256) throw new FingerprintMismatch(asset.id);
  if (mp4) {
    if (invalidContainer || !mp4.complete(expectedSeconds)) throw new Error("vip_media_integrity");
    return { id: asset.id, bytes, sha256: asset.sha256, width: null, height: null };
  }
  const image = sharp(Buffer.concat(jpeg), { limitInputPixels: 16_777_216, failOn: "warning" });
  const info = await image.metadata();
  if (info.format !== "jpeg" || !info.width || !info.height || (info.pages ?? 1) !== 1) throw new Error("vip_media_integrity");
  await image.stats(); // Exercise the decoder, including corrupt/truncated payloads.
  return { id: asset.id, bytes, sha256: asset.sha256, width: info.width, height: info.height };
}

export async function publishVipMosaicMedia(request: Request, backend: Backend) {
  const reply = (status: number, data: object) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
  const target = new URL(request.url);
  const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
  if (request.method !== "POST" || target.pathname !== VIP_MOSAIC_PUBLICATION_PATH || target.search ||
      !proof || !uuid.safeParse(proof.agentId).success) return reply(401, { ok: false });
  try {
    const key = await backend.key(proof.agentId);
    const body = key && await readVipMosaicBody(request);
    if (!key || !body || !verifyInstallationSignature({
      publicKeyPem: key.publicKeyPem, expectedAgentId: key.agentId, expectedKeyId: key.keyId, proof,
      method: "POST", pathAndQuery: VIP_MOSAIC_PUBLICATION_PATH, body,
    })) return reply(401, { ok: false });

    let input;
    try { input = deliveryRequest.parse(JSON.parse(body.toString("utf8"))); }
    catch { return reply(400, { ok: false }); }
    const identifiers = { p_agent: proof.agentId, p_key: proof.keyId, p_batch: input.batchId, p_event: input.eventId };
    const manifest = input.action === "prepare" ? [...input.manifest].sort((a, b) => a.label.localeCompare(b.label)) : null;
    if (manifest && (new Set(manifest.map((item) => item.label)).size !== manifest.length ||
        !manifest.some((item) => item.label === "clip") || !manifest.some((item) => item.label === "peak"))) {
      return reply(400, { ok: false });
    }
    const prepared = await backend.rpc("prepare_vip_mosaic_publication", { ...identifiers,
      p_nonce: proof.nonce, p_timestamp: proof.timestampMs, p_manifest: manifest,
    });
    if (prepared.error) return reply(503, { ok: false });
    if (!prepared.data) return reply(403, { ok: false });
    const draft = prepared.data as { state: string; eventId?: string | null; analysis?: unknown; assets?: unknown; lease?: unknown; expectedSeconds?: unknown };
    if (draft.state === "delivered") return reply(200, { ok: true, state: draft.state, eventId: draft.eventId });
    if (draft.state !== "ready") return reply(409, { ok: false, state: draft.state });
    const assets = z.array(assetSchema).min(2).max(4).parse(draft.assets);
    if (input.action === "prepare") {
      const tickets = await Promise.all(assets.map(async (asset) => ({
        label: asset.label, mime: asset.mime, url: await backend.ticket(asset),
      })));
      return reply(200, { ok: true, state: "ready", tickets });
    }

    const lease = uuid.parse(draft.lease);
    try {
      const expectedSeconds = z.number().positive().max(310).parse(draft.expectedSeconds);
      const controller = new AbortController();
      let verified;
      try {
        const signal = AbortSignal.any([request.signal, controller.signal]);
        verified = await Promise.all(assets.map((asset) => verifyAsset(asset, backend, signal, expectedSeconds)));
      } catch (error) {
        controller.abort();
        if (error instanceof FingerprintMismatch && !request.signal.aborted) {
          const renewed = await backend.rpc("renew_vip_mosaic_media_path", {
            ...identifiers, p_lease: lease, p_asset: error.assetId,
          });
          if (renewed.data === true && !renewed.error) return reply(409, { ok: false, state: "media_retry" });
        }
        return reply(409, { ok: false, state: "media_unverified" });
      }
      request.signal.throwIfAborted();
      // The grouped model is never given camera zone/entity IDs. Keep that
      // constraint when projecting into the common camera timeline.
      const analysis = sanitizePostgresJson(normalizeAnalyzedEventZones(AnalyzedEventSchema.parse(draft.analysis), new Set()));
      const committed = await backend.rpc("commit_vip_mosaic_publication", { ...identifiers, p_lease: lease,
        p_analysis: analysis, p_verified_assets: verified,
      });
      if (committed.error) return reply(503, { ok: false });
      if (!committed.data) return reply(403, { ok: false });
      const result = committed.data as { state: string; eventId?: string | null };
      return result.state === "delivered"
        ? reply(200, { ok: true, state: result.state, eventId: result.eventId })
        : reply(409, { ok: false, state: result.state });
    } finally {
      await Promise.resolve(backend.rpc("release_vip_mosaic_media_verification", {
        p_batch: input.batchId, p_event: input.eventId, p_lease: lease,
      })).catch(() => undefined);
    }
  } catch {
    return reply(503, { ok: false });
  }
}

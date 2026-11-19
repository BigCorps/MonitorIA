import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";

/**
 * P2 RTSP pull: *never* store camera passwords in plain job arguments.
 * Validate on the server; the VM must independently resolve and pin DNS
 * to a single global IPv4 before opening the source.
 *
 * This module is not yet connected to the operator UI or live provisioner.
 */
export const SEALED_RTSP_VERSION = 1 as const;
export const MAX_RTSP_URL_LENGTH = 1024;
export const rtspSealedSourceSchema = z.object({
  v: z.literal(SEALED_RTSP_VERSION),
  iv: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  ct: z.string().regex(/^[A-Za-z0-9_-]{24,4096}$/),
}).strict();

export type SealedRtspSource = z.infer<typeof rtspSealedSourceSchema>;

function globalIpv4(host: string) {
  const octets = host.split(".").map(Number);
  if (octets.length !== 4 || octets.some((v) => !Number.isInteger(v) || v < 0 || v > 255)) return false;
  const [a,b,c] = octets;
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 198 && b === 19) ||
    (a === 255)
  );
}

/** Validation is deliberately stricter than a generic URL parser. */
export function validateRtspSource(input: unknown): string {
  if (typeof input !== "string" || input.length < 13 || input.length > MAX_RTSP_URL_LENGTH
    || /[\x00-\x20\x7f\\]/.test(input) || /[^\x21-\x7e]/.test(input)) {
    throw new Error("rtsp_source_rejected");
  }
  let url: URL;
  try { url = new URL(input); } catch { throw new Error("rtsp_source_rejected"); }
  if (url.protocol !== "rtsp:" || !url.hostname || url.hash || url.searchParams.has("redirect")) {
    throw new Error("rtsp_source_rejected");
  }
  const port = url.port ? Number(url.port) : 554;
  if (![554, 8554].includes(port)) throw new Error("rtsp_source_rejected");
  if (isIP(url.hostname) === 6 || url.hostname.includes(":")) throw new Error("rtsp_source_rejected");
  if (isIP(url.hostname) === 4) {
    if (!globalIpv4(url.hostname)) throw new Error("rtsp_source_rejected");
  } else if (!/^(?=.{1,253}$)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(url.hostname)
    || url.hostname.split(".").some((part) => part.startsWith("-") || part.endsWith("-"))
    || url.hostname.endsWith(".local") || url.hostname.endsWith(".internal")) {
    throw new Error("rtsp_source_rejected");
  }
  if (url.pathname === "/" && !url.search) throw new Error("rtsp_source_rejected");
  return input; // Do not normalize/destroy escaped camera paths or passwords.
}

function key(secret: Buffer) {
  if (secret.length < 32) throw new Error("provisioner_key_invalid");
  return createHmac("sha256", secret)
    .update("monitoria-cloud-provisioner/v1/rtsp-source-aes256gcm")
    .digest();
}

function aad(jobId: string, requestId: string) {
  if (!z.string().uuid().safeParse(jobId).success ||
      !z.string().uuid().safeParse(requestId).success) throw new Error("invalid_source_binding");
  return Buffer.from("monitoria-cloud-rtsp-source/v1:" + jobId + ":" + requestId, "ascii");
}

/** Only the authenticated Vercel server seals source credentials; no plaintext in DB. */
export function sealRtspSource(
  url: unknown, secret: Buffer, jobId: string, requestId: string,
): SealedRtspSource {
  const validated = validateRtspSource(url);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  cipher.setAAD(aad(jobId, requestId));
  const ct = Buffer.concat([cipher.update(validated, "ascii"), cipher.final(), cipher.getAuthTag()]);
  return { v: 1, iv: iv.toString("base64url"), ct: ct.toString("base64url") };
}

/** Test helper: production VM implementation independently decrypts and revalidates. */
export function openRtspSource(
  sealed: SealedRtspSource, secret: Buffer, jobId: string, requestId: string,
): string {
  const parsed = rtspSealedSourceSchema.parse(sealed);
  const iv = Buffer.from(parsed.iv, "base64url");
  const sealedBytes = Buffer.from(parsed.ct, "base64url");
  if (iv.length !== 12 || sealedBytes.length < 17) throw new Error("source_envelope_invalid");
  const decipher = createDecipheriv("aes-256-gcm", key(secret), iv);
  decipher.setAAD(aad(jobId, requestId));
  decipher.setAuthTag(sealedBytes.subarray(-16));
  return validateRtspSource(Buffer.concat([
    decipher.update(sealedBytes.subarray(0,-16)), decipher.final(),
  ]).toString("ascii"));
}

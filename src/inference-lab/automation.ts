import { constants, createCipheriv, createPublicKey, publicEncrypt, randomBytes, verify } from "node:crypto";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { historyPilotOrganization } from "./scope";

const uuid = z.string().uuid();
const grantSchema = z.object({
  signingKey: z.string().max(200),
  recipientKey: z.string().max(1200),
  expiresAt: z.number().int(),
  allowClips: z.boolean().optional(),
  allowStation: z.boolean().optional(),
  events: z.array(uuid).min(1).max(32),
}).strict();
const proofSchema = z.object({
  eventId: uuid,
  part: z.union([z.enum(["all", "0", "1", "2", "3", "4", "station"]), z.string().regex(/^clip-(?:0|[1-9][0-9]?)$/)]),
  expires: z.coerce.number().int(),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
const MAX_PROOF_SECONDS = 90;
const MAX_GRANT_SECONDS = 24 * 60 * 60;

export function verifyHistoryProof(url: URL, rawGrant: string | undefined, now: number,
  authorization: string | null, allowSignedQuery: boolean) {
  if (!rawGrant || rawGrant.length > 4096) return null;
  const header = authorization?.match(/^MonitorIA ([0-9]{10})\.([A-Za-z0-9_-]{86})$/);
  if (!header && !allowSignedQuery) return null;
  const proof = proofSchema.safeParse({
    eventId: url.searchParams.get("event"),
    part: url.searchParams.get("part") ?? "all",
    expires: header?.[1] ?? url.searchParams.get("expires"),
    signature: header?.[2] ?? url.searchParams.get("signature"),
  });
  if (!proof.success) return null;
  const { eventId, part, expires, signature } = proof.data;
  if (expires <= now || expires > now + MAX_PROOF_SECONDS) return null;
  try {
    const grant = grantSchema.safeParse(JSON.parse(rawGrant));
    if (!grant.success || expires > grant.data.expiresAt || grant.data.expiresAt > now + MAX_GRANT_SECONDS ||
      !grant.data.events.includes(eventId) || (part.startsWith("clip-") && grant.data.allowClips !== true) ||
      ((part === "station") !== (grant.data.allowStation === true))) return null;
    const signingKey = createPublicKey(grant.data.signingKey);
    const recipientKey = createPublicKey(grant.data.recipientKey);
    if (signingKey.asymmetricKeyType !== "ed25519" || recipientKey.asymmetricKeyType !== "rsa" ||
      (recipientKey.asymmetricKeyDetails?.modulusLength ?? 0) < 3072) return null;
    const context = Buffer.from(["monitoria-history-automation/1", url.origin, historyPilotOrganization, eventId, part, expires].join("\n"));
    if (!verify(null, context, signingKey, Buffer.from(signature, "base64url"))) return null;
    return { eventId, part, context, recipientKey, grantExpiresAt: grant.data.expiresAt };
  } catch {
    return null;
  }
}

export function sealHistoricalPart(payload: unknown, proof: NonNullable<ReturnType<typeof verifyHistoryProof>>) {
  const raw = Buffer.from(JSON.stringify(payload));
  if (raw.length > 4_000_000) throw Error("historical_packet_size");
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(proof.context);
  const body = Buffer.concat([cipher.update(gzipSync(raw)), cipher.final()]);
  const wrapped = publicEncrypt({ key: proof.recipientKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, key);
  return "MIH1." + [wrapped, iv, cipher.getAuthTag(), body].map((chunk) => chunk.toString("base64url")).join(".");
}

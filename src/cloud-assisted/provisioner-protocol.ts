import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { rtspSealedSourceSchema } from "@/src/cloud-assisted/rtsp-source-seal";

/**
 * Protocolo do provisionador de SAÍDA da VM (P1).
 *
 * - A VM nunca recebe conexões: ela faz polling HTTPS autenticado por HMAC.
 * - Cada job é um envelope ASCII canônico assinado no momento em que o
 *   operador autenticado (sessão + MFA + allowlist) o enfileira. Quem só
 *   consegue escrever no banco não forja jobs: a chave fica na Vercel e na VM.
 * - Operações formam uma allowlist FECHADA. Não existe campo de comando,
 *   caminho, URL, shell ou argumento livre.
 * - Segredos (código de pareamento, link RTMP) nunca entram no envelope.
 */
export const PROVISIONER_PROTOCOL_VERSION = 1;
export const PROVISIONER_OPERATIONS = [
  "provision_rtmp_link",
  "provision_rtsp_pull",
  "verify",
  "start",
  "stop",
  "reveal_link",
] as const;
export type ProvisionerOperation = (typeof PROVISIONER_OPERATIONS)[number];
export const JOB_TTL_SECONDS = 15 * 60;
export const REQUEST_SKEW_SECONDS = 60;

const uuid = z.string().uuid();
const vmId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/);
/** Chave pública P-256 não comprimida (65 bytes) em base64url sem padding. */
export const recipientKeySchema = z.string().regex(/^[A-Za-z0-9_-]{87}$/)
  .refine((value) => Buffer.from(value, "base64url")[0] === 4, "invalid_recipient_key");

export const jobEnvelopeSchema = z.object({
  v: z.literal(PROVISIONER_PROTOCOL_VERSION),
  jobId: uuid,
  vmId,
  requestId: uuid,
  organizationId: uuid,
  installationId: uuid.nullable(),
  createdBy: uuid,
  expectedRevision: z.number().int().nonnegative().nullable(),
  operation: z.enum(PROVISIONER_OPERATIONS),
  args: z.union([
    z.object({}).strict(),
    z.object({ recipientPublicKey: recipientKeySchema }).strict(),
    z.object({ sealedSource: rtspSealedSourceSchema }).strict(),
  ]),
  issuedAt: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
}).strict().superRefine((job, ctx) => {
  const reveal = job.operation === "reveal_link";
  const rtsp = job.operation === "provision_rtsp_pull";
  if (reveal !== ("recipientPublicKey" in job.args) || rtsp !== ("sealedSource" in job.args)) {
    ctx.addIssue({ code: "custom", message: "invalid_args" });
  }
  const provision = job.operation === "provision_rtmp_link" || rtsp;
  if (provision !== (job.installationId === null) || provision !== (job.expectedRevision !== null)) {
    ctx.addIssue({ code: "custom", message: "invalid_installation" });
  }
  if (job.expiresAt <= job.issuedAt || job.expiresAt - job.issuedAt > JOB_TTL_SECONDS) {
    ctx.addIssue({ code: "custom", message: "invalid_ttl" });
  }
});
export type JobEnvelope = z.infer<typeof jobEnvelopeSchema>;

/** Igual a json.dumps(obj, sort_keys=True, separators=(',', ':')) para ASCII. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    if (typeof value === "string" && !/^[\x20-\x7e]*$/.test(value)) throw new Error("non_ascii_canonical_value");
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("non_integer_canonical_value");
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${canonicalJson(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  throw new Error("unsupported_canonical_value");
}

/** Segredo: 32+ bytes em base64url, configurado apenas na Vercel e na VM. */
export function decodeProvisionerSecret(raw: string | undefined): Buffer | null {
  if (!raw || !/^[A-Za-z0-9_-]{43,}$/.test(raw.trim())) return null;
  const secret = Buffer.from(raw.trim(), "base64url");
  return secret.length >= 32 ? secret : null;
}

function subkey(secret: Buffer, purpose: "job" | "request" | "delivery") {
  return createHmac("sha256", secret).update(`monitoria-cloud-provisioner/v1/${purpose}`).digest();
}

function safeEqualHex(expected: string, received: string) {
  if (!/^[a-f0-9]{64}$/.test(received)) return false;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(received, "hex"));
}

export function signJob(envelope: JobEnvelope, secret: Buffer): string {
  const parsed = jobEnvelopeSchema.parse(envelope);
  return createHmac("sha256", subkey(secret, "job")).update(canonicalJson(parsed)).digest("hex");
}

export function verifyJob(envelope: unknown, signature: string, secret: Buffer): envelope is JobEnvelope {
  const parsed = jobEnvelopeSchema.safeParse(envelope);
  if (!parsed.success) return false;
  return safeEqualHex(signJob(parsed.data, secret), signature);
}

/**
 * MAC de entrega do claim: amarra installationId (vindo da RPC prepare) e o
 * hash do código de pareamento ao job assinado. A VM recusa se não conferir.
 */
export function deliveryMac(jobId: string, installationId: string | null, pairingCode: string | null, secret: Buffer) {
  const codeHash = pairingCode === null ? "-" : createHash("sha256").update(pairingCode).digest("hex");
  return createHmac("sha256", subkey(secret, "delivery")).update([jobId, installationId ?? "-", codeHash].join("\n")).digest("hex");
}

export function sha256Hex(body: Uint8Array) {
  return createHash("sha256").update(body).digest("hex");
}

export function requestSignaturePayload(input: {
  method: string; path: string; vmId: string; timestamp: number; nonce: string; body: Uint8Array;
}) {
  return [input.method.toUpperCase(), input.path, input.vmId, String(input.timestamp), input.nonce, sha256Hex(input.body)].join("\n");
}

export function signRequest(input: Parameters<typeof requestSignaturePayload>[0], secret: Buffer) {
  return createHmac("sha256", subkey(secret, "request")).update(requestSignaturePayload(input)).digest("hex");
}

const headerSchema = z.object({
  vmId,
  timestamp: z.string().regex(/^[0-9]{10}$/).transform(Number),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{22,64}$/),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});

/**
 * Verifica a requisição da VM: HMAC sobre método, caminho, VM, horário, nonce e
 * hash do corpo, com janela de ±60 s. O nonce é consumido no banco (anti-replay).
 */
export function verifyVmRequest(
  input: { method: string; path: string; headers: Headers; body: Uint8Array },
  secret: Buffer,
  expectedVmId: string,
  nowSeconds = Math.floor(Date.now() / 1000),
) {
  const parsed = headerSchema.safeParse({
    vmId: input.headers.get("x-monitoria-vm"),
    timestamp: input.headers.get("x-monitoria-timestamp"),
    nonce: input.headers.get("x-monitoria-nonce"),
    signature: input.headers.get("x-monitoria-signature"),
  });
  if (!parsed.success || parsed.data.vmId !== expectedVmId) return null;
  if (Math.abs(nowSeconds - parsed.data.timestamp) > REQUEST_SKEW_SECONDS) return null;
  const expected = signRequest({ ...parsed.data, method: input.method, path: input.path, body: input.body }, secret);
  return safeEqualHex(expected, parsed.data.signature) ? parsed.data : null;
}

/* ---------- Resultado devolvido pela VM: somente campos não sensíveis ---------- */

export const PROVISIONER_ERROR_CODES = [
  "capacity_unavailable", "inventory_rejected", "apply_failed", "runtime_failed",
  "pairing_failed", "discovery_failed", "verification_failed", "unknown_installation",
  "installation_mismatch", "link_unavailable", "crypto_unavailable", "job_rejected",
  "job_expired", "agent_artifact_unavailable", "internal",
] as const;

const verification = z.object({
  isolatedFirewall: z.boolean(),
  persistentMount: z.boolean(),
  ipc: z.boolean(),
  backendTls: z.boolean(),
  paired: z.boolean().nullable(),
  camerasRunning: z.number().int().min(0).max(64).nullable(),
  lastHeartbeatAt: z.string().datetime({ offset: true }).nullable(),
}).strict();

export const jobResultSchema = z.object({
  installationId: uuid.optional(),
  agentId: uuid.optional(),
  cameraId: uuid.optional(),
  runtimeActive: z.boolean().optional(),
  linkReady: z.boolean().optional(),
  sourceReady: z.boolean().optional(),
  connectedCameras: z.number().int().min(0).max(64).optional(),
  verification: verification.optional(),
  sealedLink: z.object({
    epk: recipientKeySchema,
    iv: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
    ct: z.string().regex(/^[A-Za-z0-9_-]{40,400}$/),
  }).strict().optional(),
}).strict();
export type JobResult = z.infer<typeof jobResultSchema>;

export const completionSchema = z.discriminatedUnion("ok", [
  z.object({ jobId: uuid, ok: z.literal(true), result: jobResultSchema }).strict(),
  z.object({ jobId: uuid, ok: z.literal(false), errorCode: z.enum(PROVISIONER_ERROR_CODES), result: jobResultSchema.optional() }).strict(),
]);

export const operatorJobRequestSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("provision_rtmp_link"), revision: z.number().int().nonnegative() }).strict(),
  z.object({ operation: z.literal("provision_rtsp_pull"), revision: z.number().int().nonnegative(),
    sourceUrl: z.string().min(13).max(2048) }).strict(),
  z.object({ operation: z.enum(["verify", "start", "stop"]) }).strict(),
  z.object({ operation: z.literal("reveal_link"), recipientPublicKey: recipientKeySchema }).strict(),
]);

/** Flag própria, desligada por padrão; exige backend assistido ativo + segredo + VM. */
export function provisionerConfig(env: Record<string, string | undefined> = process.env) {
  if (env.MONITORIA_CLOUD_PROVISIONER_ENABLED !== "true") return null;
  const secret = decodeProvisionerSecret(env.MONITORIA_CLOUD_PROVISIONER_SECRET);
  const id = vmId.safeParse(env.MONITORIA_CLOUD_PROVISIONER_VM_ID);
  if (!secret || !id.success) return null;
  return { secret, vmId: id.data };
}

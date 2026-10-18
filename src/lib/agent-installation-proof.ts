/**
 * MonitorIA Agent 1.0.4 — contrato criptográfico de prova de instalação.
 *
 * Módulo puro: ainda NÃO conectado ao fluxo de autenticação em produção.
 * A política pop-v1 somente poderá ser ligada depois do registro atômico
 * de chaves no backend e de um armazenamento de nonce anti-replay.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";

const CONTEXT = "MONITORIA-AGENT-POP-V1";
const MAX_CLOCK_SKEW_MS = 90_000;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,86}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86,88}$/;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/;

export type AgentInstallationProof = Readonly<{
  version: "pop-v1";
  agentId: string;
  keyId: string;
  timestampMs: number;
  nonce: string;
  bodySha256: string;
  signature: string;
}>;

export function sha256Hex(body: Uint8Array) {
  return createHash("sha256").update(body).digest("hex");
}

export function installationKeyId(publicKeyPem: string) {
  const publicKey = createPublicKey(publicKeyPem);
  // Enrollment is irreversible without authorized repair. Never register an
  // RSA/P-256 key that the fixed-length Ed25519 PoP protocol cannot use.
  if (publicKey.asymmetricKeyType !== "ed25519") {
    throw new Error("installation_key_must_be_ed25519");
  }
  const der = publicKey.export({
    type: "spki",
    format: "der",
  });
  return createHash("sha256").update(der).digest("hex");
}

export function generateInstallationIdentity() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { privateKeyPem: privateKey, publicKeyPem: publicKey, keyId: installationKeyId(publicKey) };
}

function validTarget(method: string, pathAndQuery: string, agentId: string) {
  if (!/^[A-Z]+$/.test(method)) throw new Error("invalid_method");
  if (!pathAndQuery.startsWith("/") || /[\r\n]/.test(pathAndQuery)) throw new Error("invalid_target");
  if (!/^[0-9a-f-]{36}$/i.test(agentId)) throw new Error("invalid_agent_id");
}

export function canonicalInstallationMessage(input: {
  agentId: string;
  keyId: string;
  method: string;
  pathAndQuery: string;
  timestampMs: number;
  nonce: string;
  bodySha256: string;
}) {
  validTarget(input.method, input.pathAndQuery, input.agentId);
  if (!DIGEST_PATTERN.test(input.keyId) || !DIGEST_PATTERN.test(input.bodySha256))
    throw new Error("invalid_digest");
  if (!Number.isSafeInteger(input.timestampMs) || input.timestampMs < 0)
    throw new Error("invalid_timestamp");
  if (!NONCE_PATTERN.test(input.nonce)) throw new Error("invalid_nonce");
  return Buffer.from([
    CONTEXT,
    input.agentId,
    input.keyId,
    input.method,
    input.pathAndQuery,
    String(input.timestampMs),
    input.nonce,
    input.bodySha256,
    "",
  ].join("\n"), "utf8");
}

export function signInstallationRequest(input: {
  privateKeyPem: string;
  agentId: string;
  keyId: string;
  method: string;
  pathAndQuery: string;
  body: Uint8Array;
  timestampMs?: number;
  nonce?: string;
}): AgentInstallationProof {
  const timestampMs = input.timestampMs ?? Date.now();
  const nonce = input.nonce ?? randomBytes(24).toString("base64url");
  const bodySha256 = sha256Hex(input.body);
  const message = canonicalInstallationMessage({
    ...input, timestampMs, nonce, bodySha256,
  });
  const signature = sign(null, message, createPrivateKey(input.privateKeyPem)).toString("base64url");
  return { version: "pop-v1", agentId: input.agentId, keyId: input.keyId, timestampMs, nonce, bodySha256, signature };
}

/**
 * Valida apenas forma, validade temporal, payload e criptografia.
 * O backend TEM que confirmar o vínculo agent_id/key_id com uma chave
 * registrada E reivindicar o nonce atomicamente antes de autorizar ação.
 * Sem essas duas etapas, esta função não é controle anti-clonagem completo.
 */
export function verifyInstallationSignature(input: {
  publicKeyPem: string;
  expectedAgentId: string;
  expectedKeyId: string;
  method: string;
  pathAndQuery: string;
  body: Uint8Array;
  proof: AgentInstallationProof;
  nowMs?: number;
}): boolean {
  try {
    const { proof } = input;
    if (proof.version !== "pop-v1" || proof.agentId !== input.expectedAgentId) return false;
    if (proof.keyId !== input.expectedKeyId || proof.keyId !== installationKeyId(input.publicKeyPem)) return false;
    if (!SIGNATURE_PATTERN.test(proof.signature)) return false;
    const nowMs = input.nowMs ?? Date.now();
    if (!Number.isSafeInteger(nowMs) || Math.abs(nowMs - proof.timestampMs) > MAX_CLOCK_SKEW_MS) return false;
    if (sha256Hex(input.body) !== proof.bodySha256) return false;
    const message = canonicalInstallationMessage({
      agentId: proof.agentId,
      keyId: proof.keyId,
      method: input.method,
      pathAndQuery: input.pathAndQuery,
      timestampMs: proof.timestampMs,
      nonce: proof.nonce,
      bodySha256: proof.bodySha256,
    });
    return verify(null, message, createPublicKey(input.publicKeyPem), Buffer.from(proof.signature, "base64url"));
  } catch {
    return false;
  }
}

import { createHash, createPrivateKey, randomBytes, sign } from "node:crypto";

/**
 * Agent v1.0.4 — parte cliente da prova de posse da instalação.
 * Ainda não habilita autenticação no runtime: depende do cadastro atômico
 * de uma chave pública no backend e de cofre/upgrade compatíveis.
 */
export type InstallationSigner = Readonly<{
  agentId: string;
  keyId: string;
  privateKeyPem: string;
}>;

export type InstallationProofHeader = Readonly<{
  version: "pop-v1";
  agentId: string;
  keyId: string;
  timestampMs: number;
  nonce: string;
  bodySha256: string;
  signature: string;
}>;

const HASH_RE = /^[a-f0-9]{64}$/;
const ID_RE = /^[a-f0-9-]{36}$/i;

export function installationBodyBytes(body: BodyInit | null | undefined): Buffer {
  if (body == null) return Buffer.alloc(0);
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  // stream/FormData bodies cannot be read reliably for canonical signing
  // without consuming or reserializing them; fail closed instead.
  throw new Error("unsupported_signed_request_body");
}

export function signInstallationHttpRequest(
  identity: InstallationSigner,
  method: string,
  target: string,
  body: BodyInit | null | undefined,
  timestampMs = Date.now(),
  nonce = randomBytes(24).toString("base64url"),
): InstallationProofHeader {
  const url = new URL(target);
  if (url.protocol !== "https:" && !(url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")) {
    throw new Error("insecure_signed_request_target");
  }
  if (!ID_RE.test(identity.agentId) || !HASH_RE.test(identity.keyId)) {
    throw new Error("invalid_installation_identity");
  }
  const normalizedMethod = method.toUpperCase();
  if (!/^[A-Z]+$/.test(normalizedMethod)) throw new Error("invalid_method");
  if (!Number.isSafeInteger(timestampMs) || timestampMs < 0) throw new Error("invalid_timestamp");
  if (!/^[a-zA-Z0-9_-]{22,86}$/.test(nonce)) throw new Error("invalid_nonce");
  const bodySha256 = createHash("sha256").update(installationBodyBytes(body)).digest("hex");
  const message = Buffer.from([
    "MONITORIA-AGENT-POP-V1",
    identity.agentId,
    identity.keyId,
    normalizedMethod,
    url.pathname + url.search,
    String(timestampMs),
    nonce,
    bodySha256,
    "",
  ].join("\n"), "utf8");
  const signature = sign(null, message, createPrivateKey(identity.privateKeyPem)).toString("base64url");
  return {
    version: "pop-v1",
    agentId: identity.agentId,
    keyId: identity.keyId,
    timestampMs,
    nonce,
    bodySha256,
    signature,
  };
}

export function encodeInstallationProofHeader(proof: InstallationProofHeader): string {
  return Buffer.from(JSON.stringify(proof)).toString("base64url");
}

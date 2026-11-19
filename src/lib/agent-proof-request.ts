import { createHash, createPublicKey, verify } from "node:crypto";
import { canonicalInstallationMessage, type AgentInstallationProof } from "./agent-installation-proof";

/** A prova é o mesmo JSON base64url emitido pelo Core v1.0.4. */
export const INSTALLATION_PROOF_HEADER = "x-monitoria-installation-proof";

export type RegisteredInstallationKey = Readonly<{
  agentId: string;
  keyId: string;
  publicKeyPem: string;
}>;

export function decodeInstallationProofHeader(value: string | null): AgentInstallationProof | null {
  if (!value || value.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const decoded = Buffer.from(value, "base64url");
    if (decoded.length > 2048 || decoded.toString("base64url") !== value) return null;
    const proof: unknown = JSON.parse(decoded.toString("utf8"));
    if (!proof || typeof proof !== "object" || Array.isArray(proof)) return null;
    const p = proof as Record<string, unknown>;
    if (p.version !== "pop-v1" || typeof p.agentId !== "string" ||
        typeof p.keyId !== "string" || typeof p.nonce !== "string" ||
        typeof p.bodySha256 !== "string" || typeof p.signature !== "string" ||
        typeof p.timestampMs !== "number") return null;
    return p as AgentInstallationProof;
  } catch {
    return null;
  }
}

/**
 * Mecanismo puro de validação; o chamador precisa buscar a chave registrada
 * de maneira autoritativa e executar claimNonce ATÔMICO no banco.
 *
 * O limite evita consumir memória ilimitada e deve respeitar o maior payload
 * de evidência aceito pela API. Usa hash em streaming para não copiar imagens.
 */
export async function verifyInstallationHttpRequest(
  request: Request,
  key: RegisteredInstallationKey,
  claimNonce: (agentId: string, nonce: string, timestampMs: number) => Promise<boolean>,
  options: { nowMs?: number; maxBodyBytes?: number; maxReadMs?: number } = {},
): Promise<boolean> {
  const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
  if (!proof || proof.agentId !== key.agentId || proof.keyId !== key.keyId) return false;

  // Verify identity, clock and Ed25519 BEFORE reading potentially large JPEG
  // bodies. A copied bearer token without the installation key cannot force
  // the backend to hash megabytes per request.
  try {
    const now = options.nowMs ?? Date.now();
    if (!Number.isSafeInteger(now) || Math.abs(now - proof.timestampMs) > 90_000) return false;
    if (!/^[A-Za-z0-9_-]{86,88}$/.test(proof.signature)) return false;
    const target = new URL(request.url);
    const canonical = canonicalInstallationMessage({
      agentId: proof.agentId,
      keyId: proof.keyId,
      method: request.method.toUpperCase(),
      pathAndQuery: target.pathname + target.search,
      timestampMs: proof.timestampMs,
      nonce: proof.nonce,
      bodySha256: proof.bodySha256,
    });
    if (!verify(null, canonical, createPublicKey(key.publicKeyPem), Buffer.from(proof.signature, "base64url"))) {
      return false;
    }
  } catch {
    return false;
  }

  const maxBytes = options.maxBodyBytes ?? 32 * 1024 * 1024;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) return false;
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) return false;

  if (options.maxReadMs !== undefined && (!Number.isSafeInteger(options.maxReadMs) || options.maxReadMs < 1 || options.maxReadMs > 60_000)) return false;
  const hash = createHash("sha256");
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let readDeadline: AbortSignal | undefined;
  const cancelRead = () => { void reader?.cancel().catch(() => undefined); };
  try {
    reader = request.clone().body?.getReader();
    if (reader && options.maxReadMs !== undefined) {
      readDeadline = AbortSignal.timeout(options.maxReadMs);
      readDeadline.addEventListener("abort", cancelRead, { once: true });
    }
    let size = 0;
    if (reader) {
      while (true) {
        const chunk = await reader.read();
        if (readDeadline?.aborted) return false;
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > maxBytes) {
          void reader.cancel().catch(() => undefined);
          return false;
        }
        hash.update(chunk.value);
      }
    }
  } catch {
    return false;
  } finally {
    readDeadline?.removeEventListener("abort", cancelRead);
    reader?.releaseLock();
  }
  if (hash.digest("hex") !== proof.bodySha256) return false;

  try {
    // Atomic UNIQUE(agent_id,nonce) claim is intentionally last:
    // malformed or incomplete HTTP bodies never burn a valid nonce.
    return await claimNonce(key.agentId, proof.nonce, proof.timestampMs);
  } catch {
    return false;
  }
}

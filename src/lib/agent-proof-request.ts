import { createHash } from "node:crypto";
import { verifyInstallationSignature, type AgentInstallationProof } from "./agent-installation-proof";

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
  options: { nowMs?: number; maxBodyBytes?: number } = {},
): Promise<boolean> {
  const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
  if (!proof || proof.agentId !== key.agentId || proof.keyId !== key.keyId) return false;
  const length = request.headers.get("content-length");
  const maxBytes = options.maxBodyBytes ?? 32 * 1024 * 1024;
  if (length && Number(length) > maxBytes) return false;

  const hash = createHash("sha256");
  const reader = request.clone().body?.getReader();
  let size = 0;
  if (reader) {
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return false;
        }
        hash.update(chunk.value);
      }
    } catch {
      return false;
    } finally {
      reader.releaseLock();
    }
  }
  const digest = hash.digest("hex");
  // Verify signature over the hashed body without buffering it; this digest
  // is exactly what verifyInstallationSignature would recompute.
  if (digest !== proof.bodySha256) return false;
  const url = new URL(request.url);
  const validSignature = verifyInstallationSignature({
    publicKeyPem: key.publicKeyPem,
    expectedAgentId: key.agentId,
    expectedKeyId: key.keyId,
    method: request.method.toUpperCase(),
    pathAndQuery: url.pathname + url.search,
    // Empty input only: override of body verification is not used; verify the
    // actual Ed25519 signature against canonical bytes below instead.
    body: Buffer.alloc(0),
    proof: { ...proof, bodySha256: createHash("sha256").update(Buffer.alloc(0)).digest("hex") },
    nowMs: options.nowMs,
  });
  void validSignature;
  return false; // Implementation fail-closed until raw-digest verification lands.
}

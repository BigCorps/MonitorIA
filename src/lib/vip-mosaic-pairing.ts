import { createHash } from "node:crypto";
import { z } from "zod";
import { installationKeyId, verifyInstallationSignature } from "./agent-installation-proof";
import { decodeInstallationProofHeader, INSTALLATION_PROOF_HEADER } from "./agent-proof-request";

export const VIP_MOSAIC_PAIR_PATH = "/api/agent/vip-mosaic/pair";
const enrollment = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  agentId: z.string().uuid(),
  publicKeyPem: z.string().min(80).max(1024),
}).strict();

export async function readVipMosaicBody(request: Request, maximumBytes = 4096) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const deadline = AbortSignal.timeout(5_000);
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  deadline.addEventListener("abort", cancel, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const chunk = await reader.read();
      if (deadline.aborted) return null;
      if (chunk.done) return Buffer.concat(chunks);
      length += chunk.value.length;
      if (length > maximumBytes) { cancel(); return null; }
      chunks.push(chunk.value);
    }
  } finally {
    deadline.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

type PairRpc = (args: {
  p_code_hash: string;
  p_agent_id: string;
  p_key_id: string;
  p_public_key_pem: string;
}) => PromiseLike<{ data: unknown; error: unknown }>;

export async function redeemVipMosaicPairing(request: Request, register: PairRpc) {
  const reply = (status: number, payload: object) => Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
  try {
    const url = new URL(request.url);
    const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
    if (url.pathname !== VIP_MOSAIC_PAIR_PATH || url.search || request.method !== "POST" || !proof) {
      return reply(401, { ok: false });
    }
    const body = await readVipMosaicBody(request);
    if (!body) return reply(400, { ok: false });
    const { code, agentId, publicKeyPem } = enrollment.parse(JSON.parse(body.toString("utf8")));
    const keyId = installationKeyId(publicKeyPem);
    const canonicalCode = Buffer.from(code, "base64url");
    if (canonicalCode.length !== 32 || canonicalCode.toString("base64url") !== code ||
        !verifyInstallationSignature({ publicKeyPem, expectedAgentId: agentId, expectedKeyId: keyId,
          method: "POST", pathAndQuery: VIP_MOSAIC_PAIR_PATH, body, proof })) return reply(401, { ok: false });

    const result = await register({
      p_code_hash: createHash("sha256").update(code).digest("hex"),
      p_agent_id: agentId, p_key_id: keyId, p_public_key_pem: publicKeyPem,
    });
    if (result.error) return reply(503, { ok: false });
    if (result.data !== true) return reply(403, { ok: false });
    return reply(200, { ok: true, agentId });
  } catch {
    return reply(400, { ok: false });
  }
}

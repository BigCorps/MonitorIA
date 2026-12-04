import { z } from "zod";
import { verifyInstallationSignature } from "./agent-installation-proof";
import { decodeInstallationProofHeader, INSTALLATION_PROOF_HEADER, type RegisteredInstallationKey } from "./agent-proof-request";

export const VIP_MOSAIC_CONFIGURATION_PATH = "/api/agent/vip-mosaic/configuration";

type ConfigurationBackend = {
  managedDeliveryReady?: boolean;
  fixedPilotApproved?: (agentId: string) => boolean;
  key: (agentId: string) => Promise<RegisteredInstallationKey | null>;
  read: (args: {
    p_agent_id: string; p_key_id: string; p_nonce: string; p_timestamp_ms: number;
  }) => PromiseLike<{ data: unknown; error: unknown }>;
};

export async function readVipMosaicConfiguration(request: Request, backend: ConfigurationBackend) {
  const reply = (status: number, payload: object) => Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
  const url = new URL(request.url);
  const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
  if (request.method !== "GET" || url.pathname !== VIP_MOSAIC_CONFIGURATION_PATH || url.search ||
      !proof || !z.string().uuid().safeParse(proof.agentId).success) return reply(401, { ok: false });
  try {
    const key = await backend.key(proof.agentId);
    if (!key || !verifyInstallationSignature({
      publicKeyPem: key.publicKeyPem, expectedAgentId: key.agentId, expectedKeyId: key.keyId,
      method: "GET", pathAndQuery: VIP_MOSAIC_CONFIGURATION_PATH, body: Buffer.alloc(0), proof,
    })) return reply(401, { ok: false });
    const result = await backend.read({
      p_agent_id: proof.agentId, p_key_id: proof.keyId, p_nonce: proof.nonce, p_timestamp_ms: proof.timestampMs,
    });
    if (result.error) return reply(503, { ok: false });
    if (!result.data) return reply(403, { ok: false });
    const configuration = result.data as { setupOnly?: boolean; policy?: { allowed: boolean } | null };
    const approved = configuration.policy ? configuration.policy.allowed && backend.managedDeliveryReady !== false
      : backend.fixedPilotApproved?.(proof.agentId);
    return reply(200, { ok: true, configuration: {
      ...configuration,
      fixedPilotApproved: configuration.setupOnly !== true && approved === true,
    } });
  } catch {
    return reply(503, { ok: false });
  }
}

import { z } from "zod";
import { verifyInstallationSignature } from "./agent-installation-proof";
import { decodeInstallationProofHeader, INSTALLATION_PROOF_HEADER, type RegisteredInstallationKey } from "./agent-proof-request";
import { readVipMosaicBody } from "./vip-mosaic-pairing";

export const VIP_MOSAIC_GROUP_PATH = "/api/agent/vip-mosaic/groups";
const groupSchema = z.object({
  groupId: z.string().uuid(),
  revision: z.string().uuid(),
  previousRevision: z.string().uuid().nullable(),
  cameraIds: z.array(z.string().uuid()).min(1).max(24),
}).strict();

export async function registerVipMosaicGroup(request: Request, backend: {
  key: (agentId: string) => Promise<RegisteredInstallationKey | null>;
  register: (args: {
    p_agent_id: string; p_key_id: string; p_nonce: string; p_timestamp_ms: number;
    p_group_id: string; p_revision: string; p_previous_revision: string | null; p_camera_ids: string[];
  }) => PromiseLike<{ data: unknown; error: unknown }>;
}) {
  const reply = (status: number, payload: object) => Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
  try {
    const url = new URL(request.url);
    const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
    if (url.pathname !== VIP_MOSAIC_GROUP_PATH || url.search || request.method !== "POST" || !proof ||
        !z.string().uuid().safeParse(proof.agentId).success) return reply(401, { ok: false });
    const registration = await backend.key(proof.agentId);
    if (!registration) return reply(401, { ok: false });
    const body = await readVipMosaicBody(request);
    if (!body) return reply(400, { ok: false });
    if (!verifyInstallationSignature({ publicKeyPem: registration.publicKeyPem, expectedAgentId: registration.agentId,
      expectedKeyId: registration.keyId, method: "POST", pathAndQuery: VIP_MOSAIC_GROUP_PATH, body, proof })) {
      return reply(401, { ok: false });
    }

    const { groupId, revision, previousRevision, cameraIds } = groupSchema.parse(JSON.parse(body.toString("utf8")));
    const result = await backend.register({ p_agent_id: registration.agentId, p_key_id: registration.keyId,
      p_nonce: proof.nonce, p_timestamp_ms: proof.timestampMs, p_group_id: groupId,
      p_revision: revision, p_previous_revision: previousRevision, p_camera_ids: cameraIds });
    if (result.error) return reply(503, { ok: false });
    if (result.data !== true) return reply(403, { ok: false });
    return reply(200, { ok: true, groupId, revision });
  } catch {
    return reply(400, { ok: false });
  }
}

import { z } from "zod";
import { VIP_MOSAIC_MAP_PATH, mapRejections } from "../../agent/src/vip-mosaic/setup-map-contract";
import { decodeInstallationProofHeader, INSTALLATION_PROOF_HEADER, type RegisteredInstallationKey } from "./agent-proof-request";
import { verifyInstallationSignature } from "./agent-installation-proof";
import { readVipMosaicBody } from "./vip-mosaic-pairing";

const id = z.string().uuid();
const fraction = z.number().finite().min(0).max(1);
const tile = z.object({ id, name: z.string().min(1).max(120), context: z.literal(""),
  rect: z.object({ left: fraction, right: fraction, top: fraction, bottom: fraction }).strict()
    .refine(({left,right,top,bottom}) => left<right && top<bottom) }).strict();
const command = z.union([
  z.object({ action: z.literal("legacy"), source: id, groupId: id, revision: id,
    width: z.number().int().min(1).max(960), height: z.number().int().min(1).max(540), tiles: z.array(tile).min(1).max(64) }).strict(),
  z.object({ action: z.literal("bind"), source: id, revision: id }).strict(),
  z.object({ action: z.literal("read"), source: id }).strict(),
  z.object({ action: z.literal("ack"), source: id, revision: id, result: z.literal("applied") }).strict(),
  z.object({ action: z.literal("ack"), source: id, revision: id, result: z.literal("rejected"), reason: z.enum(mapRejections) }).strict(),
]);

export async function receiveVipMosaicSetupMap(request: Request, backend: {
  key(agentId: string): Promise<RegisteredInstallationKey | null>;
  allow?(agentId: string): Promise<boolean>;
  exchange(args: { p_agent: string; p_key: string; p_nonce: string; p_timestamp: number; p_command: z.infer<typeof command> }):
    PromiseLike<{ data: unknown; error: unknown }>;
}) {
  const reply = (status: number, data: object = { ok: false }) =>
    Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
  const url = new URL(request.url);
  const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
  if (request.method !== "POST" || url.pathname !== VIP_MOSAIC_MAP_PATH || url.search || !proof || !id.safeParse(proof.agentId).success) return reply(401);
  try {
    const key = await backend.key(proof.agentId);
    const bytes = key && await readVipMosaicBody(request, 40_960);
    if (!key || !bytes || !verifyInstallationSignature({ expectedAgentId: key.agentId, expectedKeyId: key.keyId,
      publicKeyPem: key.publicKeyPem, method: "POST", pathAndQuery: url.pathname, body: bytes, proof })) return reply(401);
    // The runtime may continue before the RC.7 web experience is enabled.
    if (backend.allow && !await backend.allow(proof.agentId)) return reply(200, { ok: true, map: null, confirmed: false });
    let json: unknown;
    try { json = JSON.parse(bytes.toString("utf8")); } catch { return reply(400); }
    const input = command.safeParse(json);
    if (!input.success) return reply(400);
    const result = await backend.exchange({ p_agent: proof.agentId, p_key: proof.keyId, p_nonce: proof.nonce,
      p_timestamp: proof.timestampMs, p_command: input.data });
    if (result.error) return reply(503);
    return result.data ? reply(200, { ...result.data as object, ok: true }) : reply(403);
  } catch { return reply(503); }
}

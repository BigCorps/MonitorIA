import { z } from "zod";
import { decodeInstallationProofHeader, INSTALLATION_PROOF_HEADER, verifyInstallationHttpRequest } from "@/src/lib/agent-proof-request";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const reply = (status: number, paired?: boolean) =>
    Response.json(paired === undefined ? { ok: false } : { ok: true, paired }, { status, headers: { "Cache-Control": "no-store" } });
  if (process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true") return reply(503);
  const proof = decodeInstallationProofHeader(request.headers.get(INSTALLATION_PROOF_HEADER));
  if (!proof || new URL(request.url).search || !z.string().uuid().safeParse(proof.agentId).success) return reply(401);
  const db = createAdminClient();
  const key = await db.from("agent_installation_keys").select("key_id,public_key_pem").eq("agent_id", proof.agentId).maybeSingle();
  if (key.error) return reply(503);
  if (!key.data) return reply(200, false);
  if (!await verifyInstallationHttpRequest(request, {
    agentId: proof.agentId, keyId: key.data.key_id, publicKeyPem: key.data.public_key_pem,
  }, async (agentId, nonce, timestampMs) => {
    const { error } = await db.from("agent_installation_nonces").insert({ agent_id: agentId, nonce, timestamp_ms: timestampMs });
    return !error;
  }, { maxBodyBytes: 0 })) return reply(401);

  // Enrollment survives trial expiry and does not grant capture access.
  const grant = await db.from("vip_mosaic_pairing_codes").select("redeemed_agent_id")
    .eq("redeemed_agent_id", proof.agentId).limit(1).maybeSingle();
  return grant.error ? reply(503) : reply(200, !!grant.data);
}

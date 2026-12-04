import { isVipMosaicOperationalReady } from "@/src/lib/vip-mosaic-operational-settings";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { receiveVipMosaicEvidence } from "@/src/lib/vip-mosaic-evidence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

export async function POST(request: Request) {
  const reserveMicrosUsd = Number(process.env.MONITORIA_VIP_MOSAIC_CALL_RESERVE_MICRO_USD);
  if (process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true" ||
      process.env.MONITORIA_VIP_MOSAIC_EVIDENCE_ENABLED !== "true" ||
      !Number.isSafeInteger(reserveMicrosUsd) || reserveMicrosUsd <= 0) {
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const db = createAdminClient();
  return receiveVipMosaicEvidence(request, {
    reserveMicrosUsd,
    async key(agentId) {
      if (!await isVipMosaicOperationalReady(db, agentId)) return null;
      const { data, error } = await db.from("agent_installation_keys").select("key_id,public_key_pem").eq("agent_id", agentId).maybeSingle();
      return error || !data ? null : { agentId, keyId: String(data.key_id), publicKeyPem: String(data.public_key_pem) };
    },
    rpc: (name, args) => db.rpc(name, args),
  });
}

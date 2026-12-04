import { createAdminClient } from "@/src/lib/supabase/admin";
import { vipMosaicDeliveryEnabled } from "@/src/lib/vip-mosaic-operational-settings";
import { readVipMosaicConfiguration } from "@/src/lib/vip-mosaic-configuration";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true") {
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const db = createAdminClient();
  return readVipMosaicConfiguration(request, {
    managedDeliveryReady: vipMosaicDeliveryEnabled(),
    fixedPilotApproved: (agentId) => process.env.MONITORIA_VIP_MOSAIC_FIXED_PILOT_AGENT_IDS?.split(",")
      .some((approved) => approved.trim() === agentId) === true,
    async key(agentId) {
      const { data, error } = await db.from("agent_installation_keys").select("key_id,public_key_pem").eq("agent_id", agentId).maybeSingle();
      return error || !data ? null : { agentId, keyId: String(data.key_id), publicKeyPem: String(data.public_key_pem) };
    },
    read: (args) => db.rpc("read_vip_mosaic_configuration", args),
  });
}

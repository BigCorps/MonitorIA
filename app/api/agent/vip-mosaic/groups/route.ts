import { createAdminClient } from "@/src/lib/supabase/admin";
import { registerVipMosaicGroup } from "@/src/lib/vip-mosaic-groups";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true") {
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const db = createAdminClient();
  return registerVipMosaicGroup(request, {
    async key(agentId) {
      const { data, error } = await db.from("agent_installation_keys").select("key_id,public_key_pem").eq("agent_id", agentId).maybeSingle();
      return error || !data ? null : { agentId, keyId: String(data.key_id), publicKeyPem: String(data.public_key_pem) };
    },
    register: (args) => db.rpc("register_vip_mosaic_group", args),
  });
}

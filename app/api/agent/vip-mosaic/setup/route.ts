import { createAdminClient } from "@/src/lib/supabase/admin";
import { receiveVipMosaicSetup } from "@/src/lib/vip-mosaic-setup-transport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true") return new Response(null, { status: 503 });
  const db = createAdminClient();
  return receiveVipMosaicSetup(request, {
    async key(agentId) {
      const { data, error } = await db.from("agent_installation_keys").select("key_id,public_key_pem")
        .eq("agent_id", agentId).maybeSingle();
      return error || !data ? null : { agentId, keyId: String(data.key_id), publicKeyPem: String(data.public_key_pem) };
    },
    exchange: (args) => db.rpc("exchange_vip_mosaic_setup", args),
    policy: (agentId) => db.rpc("read_vip_mosaic_managed_policy", { p_agent: agentId }),
  });
}

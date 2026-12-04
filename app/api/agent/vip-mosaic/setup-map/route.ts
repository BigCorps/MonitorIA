import { createAdminClient } from "@/src/lib/supabase/admin";
import { receiveVipMosaicSetupMap } from "@/src/lib/vip-mosaic-setup-map-transport";
import { useVipMosaicRc7Onboarding } from "@/src/lib/vip-mosaic-onboarding-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const db = createAdminClient();
  return receiveVipMosaicSetupMap(request, {
    async key(agentId) {
      const { data, error } = await db.from("agent_installation_keys").select("key_id,public_key_pem").eq("agent_id", agentId).maybeSingle();
      return error || !data ? null : { agentId, keyId: String(data.key_id), publicKeyPem: String(data.public_key_pem) };
    },
    async allow(agentId) {
      const { data, error } = await db.from("agents").select("organization_id").eq("id", agentId).maybeSingle();
      return !error && !!data && useVipMosaicRc7Onboarding(String(data.organization_id));
    },
    exchange: (args) => db.rpc("exchange_vip_mosaic_setup_map", args),
  });
}

import { createAdminClient } from "@/src/lib/supabase/admin";
import { receiveVipMosaicDiagnostics } from "@/src/lib/vip-mosaic-diagnostics";
import { isVipMosaicOperationalInstallation } from "@/src/lib/vip-mosaic-operational-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const db = createAdminClient();
  return receiveVipMosaicDiagnostics(request, {
    async key(agentId) {
      const { data, error } = await db.from("agent_installation_keys").select("key_id,public_key_pem")
        .eq("agent_id", agentId).maybeSingle();
      return error || !data ? null : { agentId, keyId: String(data.key_id), publicKeyPem: String(data.public_key_pem) };
    },
    async authorize(proof, groupId, revision) {
      const { data: config } = await db.rpc("read_vip_mosaic_configuration", {
        p_agent_id: proof.agentId, p_key_id: proof.keyId, p_nonce: proof.nonce, p_timestamp_ms: proof.timestampMs,
      });
      if (!config || (!config.policy && (config.setupOnly || !isVipMosaicOperationalInstallation(proof.agentId)))) return null;
      const group = (config.groups ?? []).find((row: { id: string; revision: string }) => row.id === groupId && row.revision === revision);
      if (!group) return null;
      const { data } = await db.from("vip_mosaic_groups").select("organization_id")
        .eq("id", groupId).eq("agent_id", proof.agentId).eq("revision", revision).eq("active", true).maybeSingle();
      return data ? { organizationId: String(data.organization_id), cameraIds: group.cameraIds } : null;
    },
    async record(organizationId, report) {
      const { error } = await db.from("vip_mosaic_group_diagnostics").upsert({
        group_id: report.groupId, organization_id: organizationId, revision: report.revision,
        received_at: new Date().toISOString(), report,
      });
      return !error;
    },
  });
}

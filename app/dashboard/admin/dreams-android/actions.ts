"use server";

import { generatePairingCode, hashPairingCode } from "@/src/lib/agent-security";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { androidPilotEnabled } from "@/src/lib/android-agent-policy";

export const DREAMS_ANDROID_SCOPE = {
  organizationId: "551ce365-83ed-40b4-9b28-574e0adb228f",
  siteId: "46846a70-9043-4a6f-917e-b75513e71c5c",
  cameraId: "0d161b00-3643-4908-a40b-e22f90f16c2e",
  linuxAgentId: "9a859110-d5bf-4df7-bb47-274392515592",
} as const;

export type AndroidPairingState = {
  status: "idle" | "issued" | "error";
  code: string | null;
  expiresAt: string | null;
  message: string | null;
};
const failed = (message: string): AndroidPairingState => ({
  status: "error", code: null, expiresAt: null, message,
});

/**
 * Issuing a code does NOT disable, reassign or stop the Linux Agent.
 * The dedicated Android pairing RPC refuses the code until the current
 * Agent has been stopped and the handoff has been committed explicitly.
 */
export async function issueDreamsAndroidPairingCode(
  _prev: AndroidPairingState,
  _form: FormData,
): Promise<AndroidPairingState> {
  const operator = await requireInternalOperator();
  if (!androidPilotEnabled()) return failed("Piloto Android desativado no servidor.");
  const db = createAdminClient();
  const { organizationId, siteId, cameraId, linuxAgentId } = DREAMS_ANDROID_SCOPE;
  const [site, camera, agent, authorization] = await Promise.all([
    db.from("sites").select("id,organization_id,name").eq("id",siteId).eq("organization_id",organizationId).maybeSingle(),
    db.from("cameras").select("id,site_id,organization_id").eq("id",cameraId).eq("site_id",siteId).eq("organization_id",organizationId).maybeSingle(),
    db.from("agents").select("id,site_id,organization_id,platform,status").eq("id",linuxAgentId).eq("site_id",siteId).eq("organization_id",organizationId).maybeSingle(),
    db.from("android_agent_project_authorizations").select("id,organization_id,site_id,enabled,expires_at,maximum_cameras,camera_ids")
      .eq("site_id",siteId).eq("organization_id",organizationId).maybeSingle(),
  ]);
  if (site.error || camera.error || agent.error || authorization.error ||
      !site.data || site.data.name !== "Ideal Life" || !camera.data || !agent.data || !authorization.data) {
    return failed("Configuração do piloto Dreams indisponível. Nenhum código emitido.");
  }
  const policy = authorization.data;
  if (policy.enabled !== true || !policy.expires_at || Date.parse(policy.expires_at) <= Date.now() ||
      policy.maximum_cameras !== 1 || !Array.isArray(policy.camera_ids) ||
      policy.camera_ids.length !== 1 || policy.camera_ids[0] !== cameraId ||
      agent.data.platform !== "linux" || !["online", "pending", "offline", "disabled"].includes(agent.data.status)) {
    return failed("A autorização do SK-210 não corresponde à câmera Ideal Life.");
  }
  const now = new Date();
  const expiration = new Date(now.getTime() + 15 * 60_000).toISOString();
  const code = generatePairingCode();
  // Never revoke unrelated Sites/cameras.
  const { error: revokeError } = await db.from("agent_pairing_codes")
    .update({ revoked_at: now.toISOString() })
    .eq("organization_id",organizationId).eq("site_id",siteId).eq("camera_id",cameraId)
    .is("used_at",null).is("revoked_at",null).gt("expires_at",now.toISOString());
  if (revokeError) return failed("Não foi possível expirar um código anterior.");
  const { error } = await db.from("agent_pairing_codes").insert({
    organization_id:organizationId,site_id:siteId,camera_id:cameraId,
    code_hash:hashPairingCode(code),created_by:operator.id,expires_at:expiration,
  });
  if (error) return failed("Falha ao emitir código temporário; nenhum Agent foi alterado.");
  return {status:"issued",code,expiresAt:expiration,message:
    "Código emitido por 15 minutos. Ele só poderá ser consumido depois do corte controlado da VM, sem alterar automaticamente o Agent Linux."};
}

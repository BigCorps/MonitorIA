"use server";

import { generatePairingCode, hashPairingCode } from "@/src/lib/agent-security";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { androidPilotEnabled } from "@/src/lib/android-agent-policy";
import { DREAMS_ANDROID_SCOPE } from "./constants";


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

// Commands are limited to the already approved physical pilot. Never accept
// organization/agent IDs, a script, URL or arbitrary argument from the form.
export async function issueDreamsAndroidRecoveryCommand(
  _previous:{message:string},form:FormData
):Promise<{message:string}>{
  const operator=await requireInternalOperator();
  const kind=String(form.get("kind")??"");
  if(!["diagnostics","restart_capture","recover_video","economy_on","economy_auto"].includes(kind))
    return {message:"Comando inválido."};
  if(!androidPilotEnabled())return {message:"Piloto Android desativado."};
  const db=createAdminClient();
  const {organizationId,siteId,cameraId,androidAgentId}=DREAMS_ANDROID_SCOPE;
  const [agent,policy]=await Promise.all([
    db.from("agents").select("id,status,version,metadata").eq("id",androidAgentId).eq("organization_id",organizationId)
      .eq("site_id",siteId).eq("android_private",true).neq("status","disabled").maybeSingle(),
    db.from("android_agent_project_authorizations").select("enabled,expires_at,maximum_cameras,camera_ids")
      .eq("organization_id",organizationId).eq("site_id",siteId).maybeSingle(),
  ]);
  if(agent.error||policy.error||!agent.data||!(agent.data.version==="0.2.23-private"||agent.data.version==="0.2.24-private")||
    agent.data.metadata?.remoteRecoveryEnabled!==true||policy.data?.enabled!==true||
    !(Date.parse(policy.data.expires_at??"")>Date.now())||policy.data.maximum_cameras!==1||
    !Array.isArray(policy.data.camera_ids)||policy.data.camera_ids.length!==1||policy.data.camera_ids[0]!==cameraId)
    return {message:"Aguardando APK 0.2.23 e autorização local de recuperação remota."};
  const now=new Date();
  const scope={organization_id:organizationId,site_id:siteId,agent_id:androidAgentId};
  const expired=await db.from("android_recovery_commands").update({status:"expired"}).match(scope)
    .in("status",["queued","delivered"]).lte("expires_at",now.toISOString());
  if(expired.error)return {message:"Fila de comandos indisponível."};
  const {error}=await db.from("android_recovery_commands").insert({...scope,kind,issued_by:operator.id,
    expires_at:new Date(now.getTime()+5*60_000).toISOString()});
  if(error)return {message:"Já existe comando pendente ou a fila está indisponível. Nenhum comando adicional emitido."};
  return {message:"Comando enfileirado por 5 minutos. Atualize a página para acompanhar a confirmação; não significa que a captura já voltou."};
}

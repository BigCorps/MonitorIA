import Link from "next/link";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { androidPilotEnabled } from "@/src/lib/android-agent-policy";
import { AdminShell } from "../admin-shell";
import { DREAMS_ANDROID_SCOPE } from "./constants";
import { DreamsAndroidPairingForm } from "./pairing-form";
import { DreamsAndroidRecoveryForm } from "./recovery-form";

export const dynamic="force-dynamic";

export default async function DreamsAndroidPilotPage() {
  const operator=await requireInternalOperator();
  const db=createAdminClient();
  const {organizationId,siteId,cameraId,androidAgentId}=DREAMS_ANDROID_SCOPE;
  const [policy,camera,agent,commands]=await Promise.all([
    db.from("android_agent_project_authorizations").select("enabled,expires_at,maximum_cameras,camera_ids")
      .eq("organization_id",organizationId).eq("site_id",siteId).maybeSingle(),
    db.from("cameras").select("id,organization_id,site_id").eq("id",cameraId)
      .eq("organization_id",organizationId).eq("site_id",siteId).maybeSingle(),
    db.from("agents").select("version,last_heartbeat_at,metadata").eq("id",androidAgentId).eq("organization_id",organizationId).eq("site_id",siteId).eq("android_private",true).maybeSingle(),
    db.from("android_recovery_commands").select("id,kind,status,result,created_at,expires_at,acknowledged_at").eq("agent_id",androidAgentId).eq("organization_id",organizationId).eq("site_id",siteId).order("created_at",{ascending:false}).limit(10),
  ]);
  const p=policy.data;
  const telemetryKeys=["thermalStatus","availableRamBytes","controlStage","videoWorkStage","videoRecoveryAttempts","processRecoveryAttempts","detectorHealthyCount","detectorProcessedFrames","detectorMaxAgeSeconds","supervisorAgeSeconds","lastInternalFailure","lastMediaFailure","networkGuardState","networkGuardFailures","networkGuardReason","cameraSourceReady","lastHeartbeatAckAgeSeconds","lastEventAckAgeSeconds","emergencyMode","remoteRecoveryEnabled"];
  const safeAgent=agent.data?{version:agent.data.version,last_heartbeat_at:agent.data.last_heartbeat_at,metadata:Object.fromEntries(telemetryKeys.map(key=>{const value=agent.data?.metadata?.[key];return [key,typeof value==="number"||typeof value==="boolean"?value:typeof value==="string"?value.slice(0,120):null];}))}:null;
  const ready=androidPilotEnabled()&&!policy.error&&!camera.error&&!!camera.data&&!!p&&
    p.enabled===true&&p.maximum_cameras===1&&Array.isArray(p.camera_ids)&&
    p.camera_ids.length===1&&p.camera_ids[0]===cameraId&&
    Date.parse(p.expires_at??"")>Date.now();
  return <AdminShell admin={{email:operator.email}} active="customers"
    eyebrow="PILOTO ANDROID · DREAMS FOODS"
    title="Transferência do caixa Ideal Life para Android"
    description="Emissão limitada ao SK-210 autorizado. Nenhum serviço ou câmera será trocado pela emissão do código."
    actions={<Link href="/dashboard/admin/customers">Voltar a Clientes</Link>}>
    <DreamsAndroidPairingForm ready={ready}/>
    <DreamsAndroidRecoveryForm ready={ready&&!agent.error&&!commands.error&&(agent.data?.version==="0.2.23-private"||agent.data?.version==="0.2.24-private")&&agent.data?.metadata?.remoteRecoveryEnabled===true} agent={safeAgent} commands={commands.data??[]} />
    <p style={{marginTop:24}}>Após gerar o código, pare exclusivamente o serviço Linux da Dreams na VM,
      confira que a captura terminou e conclua a transferência administrativa.
      O Emerson e a MediaMTX compartilhada devem permanecer ativos.
      A atualização do APK deve preservar a identidade e fila locais. A versão instalada e a comunicação atual aparecem no diagnóstico acima. Não desligue a VM antes da instalação e da conferência do vídeo.</p>
  </AdminShell>;
}

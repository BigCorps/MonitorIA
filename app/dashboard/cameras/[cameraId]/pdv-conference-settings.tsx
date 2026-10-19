import Link from "next/link";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { PdvConferenceForm } from "./pdv-conference-form";
import { getAuthorizedPdvBranches } from "@/src/pdv-legal/authorized-terminals";
import { loadPdvMonitoringSales } from "@/src/pdv-legal/monitoring-sales";

export async function PdvConferenceSettings(props: {
  organizationId: string; cameraId: string; canManage: boolean;
  zones: Array<{ id:string; name:string }>;
}) {
  // Gate conservador: sem conector configurado, não poluir Câmeras com nova seção.
  if (!props.canManage || process.env.PDV_LEGAL_PILOT_CONFIG_ENABLED !== "true") return null;
  const scope = await getPdvPilotAdminScope();
  if (!scope || scope.organizationId !== props.organizationId) return null;
  const admin = createAdminClient();
  const { data: connection, error } = await admin.from("pdv_legal_connections")
    .select("id").eq("organization_id", props.organizationId).eq("status","paused").maybeSingle();
  if (error || !connection) return null;
  const branches = getAuthorizedPdvBranches(process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON, props.organizationId);
  const { data: binding } = await admin.from("pdv_legal_camera_bindings")
    .select("branch_code,terminal_id,zone_id").eq("organization_id", props.organizationId)
    .eq("camera_id", props.cameraId).maybeSingle();
  const now=new Date();
  const activity=await loadPdvMonitoringSales({
    organizationId:props.organizationId,selectedCameraIds:[props.cameraId],
    fromIso:new Date(now.getTime()-3600_000).toISOString(),
    toIso:now.toISOString(),
  });
  return <section className="camera-detail-card" aria-label="Conferência de produtos"
    style={{marginTop:20,padding:20}}>
    <div className="panel-title-row">
      <div><span>INTEGRAÇÃO OPCIONAL</span><h2>Conferência de produtos</h2></div>
      <span className="status-chip">{activity.connected ? "Acompanhando vendas" : "Aguardando a câmera"}</span>
    </div>
    <p style={{fontSize:12,lineHeight:1.6}}>
      Escolha o caixa que esta câmera acompanha e a área onde os produtos são apresentados.
      {activity.connected
        ? " As vendas desse caixa poderão aparecer junto aos acontecimentos."
        : " A conferência começará quando a câmera e a conexão estiverem prontas."}
    </p>
    {!branches.length ? <p>As filiais e os terminais aguardam validação da conexão.</p> : props.zones.length
      ? <PdvConferenceForm cameraId={props.cameraId} zones={props.zones}
          branches={branches}
          branchCode={String(binding?.branch_code??"")} terminalId={String(binding?.terminal_id??"")}
          zoneId={String(binding?.zone_id??"")}/>
      : <p>Configure e aprove primeiro uma zona no <Link href="#perfil-inteligente">perfil inteligente da câmera</Link>.</p>}
  </section>;
}

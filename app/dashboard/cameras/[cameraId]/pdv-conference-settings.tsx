import Link from "next/link";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { PdvConferenceForm } from "./pdv-conference-form";
import { getAuthorizedPdvBranches } from "@/src/pdv-legal/authorized-terminals";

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
  return <section className="camera-detail-card" aria-label="Conferência de produtos"
    style={{marginTop:20,padding:20}}>
    <div className="panel-title-row">
      <div><span>INTEGRAÇÃO OPCIONAL</span><h2>Conferência de produtos</h2></div>
      <span className="status-chip">Em preparação</span>
    </div>
    <p style={{fontSize:12,lineHeight:1.6}}>
      Associe esta câmera ao terminal e selecione uma área já desenhada no perfil.
      Não será feita contagem nem envio de avisos até a homologação.
    </p>
    {!branches.length ? <p>As filiais e os terminais aguardam validação da conexão.</p> : props.zones.length
      ? <PdvConferenceForm cameraId={props.cameraId} zones={props.zones}
          branches={branches}
          branchCode={String(binding?.branch_code??"")} terminalId={String(binding?.terminal_id??"")}
          zoneId={String(binding?.zone_id??"")}/>
      : <p>Configure e aprove primeiro uma zona no <Link href="#perfil-inteligente">perfil inteligente da câmera</Link>.</p>}
  </section>;
}

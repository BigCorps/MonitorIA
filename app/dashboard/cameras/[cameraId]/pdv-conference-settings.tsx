import Link from "next/link";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { sharedPdvPair,sharedPdvEnabled } from "@/src/pdv-legal/shared-counter-settings";
import { PdvConferenceForm, SharedPdvConferenceForm } from "./pdv-conference-form";
import { getAuthorizedPdvBranches } from "@/src/pdv-legal/authorized-terminals";
import { loadPdvMonitoringSales } from "@/src/pdv-legal/monitoring-sales";

export async function PdvConferenceSettings(props: {
  organizationId: string; cameraId: string; canManage: boolean;
  zones: Array<{ id:string; name:string }>;
}) {
  // Gate conservador: sem conector configurado, não poluir Câmeras com nova seção.
  if (!props.canManage || process.env.PDV_LEGAL_PILOT_CONFIG_ENABLED !== "true") return null;
  const scope = await getPdvPilotAdminScope();
  if (!scope || scope.organizationId !== props.organizationId || process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID!==props.organizationId) return null;
  const admin = createAdminClient();
  const { data: connection, error } = await admin.from("pdv_legal_connections")
    .select("id").eq("organization_id", props.organizationId).eq("status","paused").maybeSingle();
  if (error || !connection) return null;
  const branches = getAuthorizedPdvBranches(process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON, props.organizationId);
  const profile=await admin.from("camera_profiles").select("id,profile_metadata").eq("organization_id",props.organizationId).eq("camera_id",props.cameraId).eq("is_active",true).maybeSingle();
  if(profile.error)return null;
  const [bindingResult,zoneResult]=await Promise.all([
    admin.from("pdv_legal_camera_bindings").select("branch_code,terminal_id,zone_id,status").eq("organization_id",props.organizationId).eq("camera_id",props.cameraId).limit(50),
    profile.data?admin.from("camera_zones").select("id,name,zone_type").eq("organization_id",props.organizationId).eq("camera_profile_id",profile.data.id).eq("zone_type","service").limit(100):Promise.resolve({data:[],error:null}),
  ]);
  const bindings=bindingResult.data??[],serviceZones=zoneResult.data??[];
  const pair=!bindingResult.error&&!zoneResult.error&&bindings.length<50&&serviceZones.length<100?sharedPdvPair(bindings,serviceZones,props.organizationId,process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON):null;
  const enabled=!!pair&&sharedPdvEnabled(profile.data?.profile_metadata?.sharedPdvReview,pair);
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
      Associe cada caixa à sua zona de serviço, sem incluir áreas de exclusão.
      A importação fiscal armazena cupons e quantidades; a validação visual exige
      sequências temporais, calibração e evidência verificável.
      {activity.connected
        ? " Os cupons importados ficam disponíveis mesmo se o vídeo for interrompido."
        : " A conferência visual permanecerá inconclusiva até a homologação."}
    </p>
    {profile.data&&pair?<div style={{margin:"16px 0"}}><SharedPdvConferenceForm key={profile.data.id+":"+String(enabled)+":"+pair.map(z=>z.id+":"+z.terminalId).join(",")} cameraId={props.cameraId} profileId={profile.data.id} zones={pair} enabled={enabled}/></div>:null}
    {!branches.length ? <p>As filiais e os terminais aguardam validação da conexão.</p> : serviceZones.length
      ? <div style={{display:"grid",gap:20}}>
          {serviceZones.map(zone=>{
            const binding=bindings?.find(b=>b.zone_id===zone.id);
            return <div key={zone.id} style={{borderTop:"1px solid #dae1e5",paddingTop:14}}>
              <h3 style={{fontSize:14,marginBottom:10}}>{zone.name}</h3>
              <PdvConferenceForm cameraId={props.cameraId} zones={[zone]}
                branches={branches}
                branchCode={String(binding?.branch_code??"")} terminalId={String(binding?.terminal_id??"")}
                zoneId={zone.id}/>
            </div>;
          })}
        </div>
      : <p>Configure e aprove primeiro uma zona de serviço no <Link href="#perfil-inteligente">perfil inteligente da câmera</Link>.</p>}
  </section>;
}

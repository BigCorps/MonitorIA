"use server";
import { revalidatePath } from "next/cache";
import { sharedPdvPair,sharedPdvMetadata } from "@/src/pdv-legal/shared-counter-settings";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { isAuthorizedPdvTerminal } from "@/src/pdv-legal/authorized-terminals";

export type PdvCameraSaveState = { status: "idle" | "error" | "saved"; message: string };

export async function savePdvConferenceBinding(
  _previous: PdvCameraSaveState,
  form: FormData,
): Promise<PdvCameraSaveState> {
  const fail = (message: string): PdvCameraSaveState => ({ status: "error", message });
  if (process.env.PDV_LEGAL_PILOT_CONFIG_ENABLED !== "true")
    return fail("Configuração de conferência não liberada.");
  const scope = await getPdvPilotAdminScope();
  if (!scope || !process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID ||
      process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID !== scope.organizationId)
    return fail("Acesso indisponível para esta organização.");
  const cameraId = String(form.get("cameraId") ?? "");
  const branchCode = String(form.get("branchCode") ?? "").trim();
  const terminalId = String(form.get("terminalId") ?? "").trim().toUpperCase();
  const zoneId = String(form.get("zoneId") ?? "");
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(cameraId) || !uuid.test(zoneId) ||
      !/^[a-zA-Z0-9_-]{1,30}$/.test(branchCode) ||
      !/^[a-zA-Z0-9:_-]{1,60}$/.test(terminalId))
    return fail("Confira o caixa, a filial e a área selecionada.");
  if (!isAuthorizedPdvTerminal(process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,
      scope.organizationId, branchCode, terminalId))
    return fail("Filial e terminal precisam ser confirmados na conexão antes da associação.");
  const admin = createAdminClient();
  const [camera, connection, zone] = await Promise.all([
    admin.from("cameras").select("id").eq("organization_id", scope.organizationId).eq("id", cameraId).maybeSingle(),
    admin.from("pdv_legal_connections").select("id").eq("organization_id", scope.organizationId).eq("status", "paused").maybeSingle(),
    admin.from("camera_zones").select("id,camera_profile_id,zone_type").eq("organization_id", scope.organizationId).eq("id", zoneId).maybeSingle(),
  ]);
  if (camera.error || connection.error || zone.error || !camera.data || !connection.data || !zone.data)
    return fail("Não encontramos conexão, câmera ou zona válidas.");
  if (zone.data.zone_type !== "service")
    return fail("A conferência só pode usar uma área de serviço; zonas de exclusão não são caixas.");
  const { data: profile, error: profileError } = await admin.from("camera_profiles")
    .select("id").eq("id", String(zone.data.camera_profile_id))
    .eq("organization_id", scope.organizationId).eq("camera_id", cameraId)
    .eq("is_active", true).maybeSingle();
  if (profileError || !profile)
    return fail("Selecione uma zona do perfil ativo desta câmera.");
  const { error } = await admin.from("pdv_legal_camera_bindings").upsert({
    organization_id: scope.organizationId, camera_id: cameraId,
    branch_code: branchCode, terminal_id: terminalId, zone_id: zoneId,
    configured_by: scope.userId, status: "draft",
    updated_at: new Date().toISOString(),
  }, { onConflict: "organization_id,camera_id,zone_id" });
  if (error) return fail("Não foi possível salvar a configuração. Tente novamente.");
  revalidatePath(`/dashboard/cameras/${cameraId}`);
  return { status: "saved", message: "Terminal vinculado à zona. A importação fiscal e a conferência visual possuem ativações independentes." };
}

/** Same manager/pilot boundary as the existing binding action. No submitted
 * polygon, organization, branch or terminal is trusted. */
export async function saveSharedPdvConference(_previous:PdvCameraSaveState,form:FormData):Promise<PdvCameraSaveState>{
 const fail=(message:string):PdvCameraSaveState=>({status:"error",message});
 const cameraId=String(form.get("cameraId")??""),profileId=String(form.get("profileId")??""),mode=String(form.get("mode")??"");
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 if(!uuid.test(cameraId)||!uuid.test(profileId)||!["individual","shared"].includes(mode))return fail("Configuração inválida.");
 if(process.env.PDV_LEGAL_PILOT_CONFIG_ENABLED!=="true")return fail("Configuração de conferência não liberada.");
 const scope=await getPdvPilotAdminScope();
 if(!scope||process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID!==scope.organizationId)return fail("Acesso indisponível para esta organização.");
 const admin=createAdminClient(),org=scope.organizationId;
 try{
  const [profile,connection,bindings,zones]=await Promise.all([
   admin.from("camera_profiles").select("id,profile_metadata,updated_at").eq("organization_id",org).eq("camera_id",cameraId).eq("id",profileId).eq("is_active",true).maybeSingle(),
   admin.from("pdv_legal_connections").select("id").eq("organization_id",org).eq("status","paused").maybeSingle(),
   admin.from("pdv_legal_camera_bindings").select("zone_id,branch_code,terminal_id,status").eq("organization_id",org).eq("camera_id",cameraId).eq("status","draft").limit(3),
   admin.from("camera_zones").select("id,name,zone_type").eq("organization_id",org).eq("camera_profile_id",profileId).limit(100),
  ]);
  if(profile.error||connection.error||bindings.error||zones.error||!profile.data||!connection.data||!bindings.data||!zones.data)return fail("Não foi possível confirmar o perfil ativo e os caixas.");
  const pair=sharedPdvPair(bindings.data,zones.data,org,process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON);
  if(mode==="shared"&&!pair)return fail("Vincule dois caixas distintos da mesma filial a duas zonas de serviço do perfil ativo.");
  const now=new Date().toISOString();
  const metadata=mode==="shared"&&pair?sharedPdvMetadata(profile.data.profile_metadata,pair,true,now):{...(profile.data.profile_metadata??{})};
  if(mode==="individual")delete metadata.sharedPdvReview;
  const updated=await admin.from("camera_profiles").update({profile_metadata:metadata,updated_at:now})
   .eq("organization_id",org).eq("camera_id",cameraId).eq("id",profileId).eq("is_active",true).eq("updated_at",profile.data.updated_at).select("id").maybeSingle();
  if(updated.error||!updated.data)return fail("O perfil mudou durante a edição. Atualize a página e tente novamente.");
  await admin.from("audit_logs").insert({organization_id:org,actor_user_id:scope.userId,action:"camera.pdv_shared_review_changed",entity_type:"camera_profile",entity_id:profileId,metadata:{camera_id:cameraId,mode,zone_ids:mode==="shared"?pair?.map(z=>z.id):[]}});
  revalidatePath(`/dashboard/cameras/${cameraId}`);
  return {status:"saved",message:mode==="shared"?"Conferência compartilhada ativada para as próximas vendas.":"Conferência individual ativada para as próximas vendas."};
 }catch{return fail("Não foi possível salvar o modo de conferência.");}
}

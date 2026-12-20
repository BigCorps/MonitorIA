import type {SupabaseClient} from "@supabase/supabase-js";
import type {PdvTemporalSequence} from "./temporal-sequence";
import {continuousCountingEnabled} from "./continuous-counting-profile";
import {selectAttendedBounds,attendedContextPolygon,type AttendedBounds} from "./attended-context";
import {parseTemporalZone} from "./temporal-zone";
import {pdvModulePolicy} from "./module-policy";

type Scope=Pick<PdvTemporalSequence,"organizationId"|"cameraId"|"sessionId"|"zoneId"|"branchId"|"terminalId"|"localReceipt"|"startedAt"|"endedAt">;
/** A separate opt-in, never inferred from a provider/customer or old profile. */
export function adaptiveVideoSamplingEnabled(metadata:unknown,scope:Scope):boolean{
 if(!continuousCountingEnabled(metadata,scope)||!metadata||typeof metadata!=="object")return false;
 const flag=pdvModulePolicy(metadata,scope.localReceipt?.moduleId,scope.cameraId)?.pdvAdaptiveVideoSampling;
 if(!flag||typeof flag!=="object"||Array.isArray(flag))return false;
 const v=flag as Record<string,unknown>;
 return v.version===1&&v.enabled===true&&v.cameraId===scope.cameraId&&v.moduleId===scope.localReceipt?.moduleId&&
   typeof v.effectiveFrom==="string"&&Number.isFinite(Date.parse(v.effectiveFrom))&&Date.parse(scope.startedAt)>=Date.parse(v.effectiveFrom);
}
/** Motion scoring uses only a separately authorized, frozen attended rectangle.
 * The normal ingestion/AI mask authorization still runs independently. */
export async function loadAdaptiveVideoBounds(db:Pick<SupabaseClient,"from">,scope:Scope):Promise<AttendedBounds|null>{
 if(!scope.localReceipt)return null;
 try{
  const signal=AbortSignal.timeout(5000);
  const [settings,clip]=await Promise.all([
   db.from("billing_accounts").select("metadata").eq("organization_id",scope.organizationId).abortSignal(signal).maybeSingle(),
   db.from("pdv_sale_clips").select("analysis_zone_id,status,expires_at,requested_start_at,requested_end_at")
    .eq("organization_id",scope.organizationId).eq("camera_id",scope.cameraId).eq("id",scope.sessionId)
    .eq("zone_id",scope.zoneId).eq("branch_code",scope.branchId).eq("terminal_id",scope.terminalId)
    .eq("local_module_id",scope.localReceipt.moduleId).eq("sale_id",scope.localReceipt.saleId).abortSignal(signal).maybeSingle()
  ]);
  if(settings.error||!adaptiveVideoSamplingEnabled(settings.data?.metadata,scope)||clip.error||!clip.data||
    !["claimed","ready"].includes(clip.data.status)||Date.parse(clip.data.expires_at)<=Date.now()||
    Date.parse(clip.data.requested_start_at)!==Date.parse(scope.startedAt)||Date.parse(clip.data.requested_end_at)!==Date.parse(scope.endedAt))return null;
  const physical=await db.from("camera_zones").select("id,camera_profile_id,polygon").eq("organization_id",scope.organizationId)
    .eq("id",clip.data.analysis_zone_id).eq("zone_type","service").abortSignal(signal).maybeSingle();
  if(physical.error||!physical.data)return null;
  const zoneRow=physical.data;
  const profileId=String(zoneRow.camera_profile_id);
  const [profile,zones]=await Promise.all([
   db.from("camera_profiles").select("id").eq("organization_id",scope.organizationId).eq("camera_id",scope.cameraId).eq("id",profileId).abortSignal(signal).maybeSingle(),
   db.from("camera_zones").select("id,polygon").eq("organization_id",scope.organizationId).eq("camera_profile_id",profileId).eq("zone_type","service").limit(25).abortSignal(signal)
  ]);
  if(profile.error||!profile.data||zones.error||!zones.data||zones.data.length<1||zones.data.length>=25||!zones.data.some(z=>z.id===zoneRow.id))return null;
  const bounds=selectAttendedBounds(settings.data?.metadata,{...scope,profileId});
  if(!bounds)return null;
  const primary=parseTemporalZone(profileId,scope.zoneId,zoneRow.polygon).polygon;
  const peers=zones.data.filter(z=>z.id!==zoneRow.id).map(z=>parseTemporalZone(profileId,String(z.id),z.polygon).polygon);
  return attendedContextPolygon(bounds,primary,peers)?bounds:null;
 }catch{return null;}
}

import type {SupabaseClient} from "@supabase/supabase-js";
import {isAuthorizedPdvTerminal} from "./authorized-terminals";
export type IntegrationCaptureAssignment=Readonly<{
 contractVersion:1;integrationId:string;organizationId:string;cameraId:string;zoneId:string;branchId:string;terminalId:string;
 enabled:true;validFrom:string;expiresAt:string;capabilities:readonly ["pdv_temporal_v1"];consentReference:string;maxGapMs:number;
}>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function polygon(value:unknown):string|null{
 if(!Array.isArray(value)||value.length<3||value.length>24)return null;
 const points=value.map(p=>p&&typeof p==="object"?p as Record<string,unknown>:{});
 if(points.some(p=>typeof p.x!=="number"||typeof p.y!=="number"||!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.x>1||p.y<0||p.y>1))return null;
 return JSON.stringify(points.map(p=>[p.x,p.y]));
}
/** Checkout/PDV capture is NOT the store entrance/closing camera opt-in.\n * Called only with the organization and camera list from authenticated agent config.
 * This grants a short capture capability, never certifies media timestamps. */
export async function loadIntegrationAssignmentGroups(admin:Pick<SupabaseClient,"from">,organizationId:string,cameraIds:readonly string[],options?:{env?:Readonly<Record<string,string|undefined>>;nowMs?:number}):Promise<Record<string,IntegrationCaptureAssignment[]>>{
 const env=options?.env??process.env,now=options?.nowMs??Date.now();
 const relativeMode=env.PDV_TEMPORAL_API_ENABLED==="true";
 if((!relativeMode&&env.PDV_INTEGRATION_AGENT_ENABLED!=="true")||env.PDV_LEGAL_PILOT_CONFIG_ENABLED!=="true"||env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED!=="true"||env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED!=="true"||env.PDV_LEGAL_PILOT_ORGANIZATION_ID!==organizationId||!uuid.test(organizationId)||!Number.isFinite(now)||cameraIds.length<1||cameraIds.length>32||cameraIds.some(id=>!uuid.test(id))||new Set(cameraIds).size!==cameraIds.length)return {};
 const signal=AbortSignal.timeout(5000),q=(table:string)=>admin.from(table);
 try{
  const [connection,gate,bindings]=await Promise.all([
   q("pdv_legal_connections").select("id,status").eq("organization_id",organizationId).abortSignal(signal).maybeSingle(),
   q(relativeMode?"pdv_temporal_gates":"pdv_visual_pilot_gates").select("enabled").eq("organization_id",organizationId).abortSignal(signal).maybeSingle(),
   q("pdv_legal_camera_bindings").select("camera_id,zone_id,branch_code,terminal_id,status").eq("organization_id",organizationId).eq("status","draft").limit(101).abortSignal(signal),
  ]);
  if(connection.error||gate.error||bindings.error||!connection.data||!uuid.test(String(connection.data.id))||connection.data.status!=="paused"||gate.data?.enabled!==true||!bindings.data?.length||bindings.data.length>100)return {};
  // Explicit capture-only authorization for newly configured official branches.
  // The legacy path is untouched; a missing new table cannot revoke it.
  const legacyTerminal=(branch:string,terminal:string)=>isAuthorizedPdvTerminal(
    env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,organizationId,branch,terminal);
  const configured=new Map<string,{siteId:string;terminals:string[]}>();
  if(relativeMode && bindings.data.some(b=>cameraIds.includes(String(b.camera_id))&&
      !legacyTerminal(String(b.branch_code),String(b.terminal_id).toUpperCase()))){
    const scopes=await q("pdv_legal_official_branches").select("branch_code,site_id,terminal_ids")
      .eq("organization_id",organizationId).eq("status","enabled").eq("capture_enabled",true)
      .abortSignal(signal).limit(101);
    if(!scopes.error&&scopes.data&&scopes.data.length<=100){
      for(const row of scopes.data){
        if(Array.isArray(row.terminal_ids)&&uuid.test(String(row.site_id)))
          configured.set(String(row.branch_code),{siteId:String(row.site_id),terminals:row.terminal_ids});
      }
    }
  }
  const out:Record<string,IntegrationCaptureAssignment[]>={};
  for(const b of bindings.data){
   const cameraId=String(b.camera_id),zoneId=String(b.zone_id),branchId=String(b.branch_code),terminalId=String(b.terminal_id).toUpperCase();
   const cameraBindings=bindings.data.filter(x=>String(x.camera_id)===cameraId);
   const legacy=legacyTerminal(branchId,terminalId);
   const scope=configured.get(branchId);
   if(cameraBindings.length>4||
      cameraBindings.some((x,i)=>cameraBindings.findIndex(y=>String(y.zone_id)===String(x.zone_id))!==i)||
      !cameraIds.includes(cameraId)||!uuid.test(zoneId)||!/^[A-F0-9]{12}$/.test(terminalId)||
      (!legacy && !scope?.terminals.includes(terminalId))||
      bindings.data.filter(x=>String(x.branch_code)===branchId&&String(x.terminal_id).toUpperCase()===terminalId).length!==1)continue;
   const [camera,rights,zone,calibrations]=await Promise.all([
    q("cameras").select("id,site_id,pairing_status").eq("organization_id",organizationId).eq("id",cameraId).abortSignal(signal).maybeSingle(),
    q("camera_entitlements").select("monitoring_allowed,plan_code,clip_enabled,capture_ends_at").eq("organization_id",organizationId).eq("camera_id",cameraId).abortSignal(signal).maybeSingle(),
    q("camera_zones").select("camera_profile_id,polygon,zone_type").eq("organization_id",organizationId).eq("id",zoneId).abortSignal(signal).maybeSingle(),
    relativeMode?Promise.resolve({data:[],error:null}):q("pdv_visual_calibrations").select("id,profile_id,zone_polygon,measured_at,clock_offset_seconds,uncertainty_ms,approval_reference").eq("organization_id",organizationId).eq("camera_id",cameraId).eq("zone_id",zoneId).eq("branch_code",branchId).eq("terminal_id",terminalId).eq("approved",true).is("revoked_at",null).order("measured_at",{ascending:false}).limit(2).abortSignal(signal),
   ]);
   if(camera.error||rights.error||zone.error||calibrations.error||(!legacy&&camera.data?.site_id!==scope?.siteId)||camera.data?.pairing_status!=="paired"||rights.data?.monitoring_allowed!==true||rights.data?.plan_code!=="intensive"||rights.data?.clip_enabled!==true||!zone.data||zone.data.zone_type!=="service"||(!relativeMode&&!calibrations.data?.length))continue;
   const entitlementEnd=rights.data.capture_ends_at===null?Infinity:Date.parse(String(rights.data.capture_ends_at));
   if(!(entitlementEnd>now))continue;
   if(relativeMode){
    if(!polygon(zone.data.polygon))continue;
    const profile=await q("camera_profiles").select("id").eq("organization_id",organizationId).eq("camera_id",cameraId).eq("id",zone.data.camera_profile_id).eq("is_active",true).abortSignal(signal).maybeSingle();
    if(profile.error||!profile.data)continue;
    const expires=Math.min(now+300000,entitlementEnd);
    (out[cameraId]??=[]).push({contractVersion:1,integrationId:String(connection.data.id),organizationId,cameraId,zoneId,branchId,terminalId,enabled:true,validFrom:new Date(now).toISOString(),expiresAt:new Date(expires).toISOString(),capabilities:["pdv_temporal_v1"],consentReference:String(connection.data.id),maxGapMs:500});
    continue;
   }
   if(calibrations.data.length>1&&calibrations.data[0]!.measured_at===calibrations.data[1]!.measured_at)continue;
   const cal=calibrations.data[0]!,measured=Date.parse(String(cal.measured_at)),zoneShape=polygon(zone.data.polygon);
   if(!uuid.test(String(cal.id))||!uuid.test(String(cal.profile_id))||cal.profile_id!==zone.data.camera_profile_id||!zoneShape||zoneShape!==polygon(cal.zone_polygon)||!Number.isFinite(measured)||measured>now||now-measured>=86400000||typeof cal.clock_offset_seconds!=="number"||!Number.isFinite(cal.clock_offset_seconds)||Math.abs(cal.clock_offset_seconds)>86400||typeof cal.uncertainty_ms!=="number"||!Number.isFinite(cal.uncertainty_ms)||cal.uncertainty_ms<0||cal.uncertainty_ms>1000||typeof cal.approval_reference!=="string"||!/^[A-Za-z0-9:_-]{1,120}$/.test(cal.approval_reference))continue;
   const profile=await q("camera_profiles").select("id").eq("organization_id",organizationId).eq("camera_id",cameraId).eq("id",cal.profile_id).eq("is_active",true).abortSignal(signal).maybeSingle();
   if(profile.error||!profile.data)continue;
   const expires=Math.min(now+300000,measured+86400000,entitlementEnd);if(expires<=now)continue;
   (out[cameraId]??=[]).push({contractVersion:1,integrationId:String(connection.data.id),organizationId,cameraId,zoneId,branchId,terminalId,enabled:true,validFrom:new Date(now).toISOString(),expiresAt:new Date(expires).toISOString(),capabilities:["pdv_temporal_v1"],consentReference:String(cal.id),maxGapMs:500});
  }
  return out;
 }catch{return {};}
}

/** Compatibility contract for Agents with a single PDV activity watcher.
 * Multi-zone cameras do NOT receive a misleading singleton capability. */
export async function loadIntegrationAssignments(
 admin:Pick<SupabaseClient,"from">,organizationId:string,cameraIds:readonly string[],
 options?:{env?:Readonly<Record<string,string|undefined>>;nowMs?:number}
):Promise<Record<string,IntegrationCaptureAssignment>>{
 const groups=await loadIntegrationAssignmentGroups(admin,organizationId,cameraIds,options);
 const singleton:Record<string,IntegrationCaptureAssignment>={};
 for(const [cameraId,assignments] of Object.entries(groups)){
  if(assignments.length===1)singleton[cameraId]=assignments[0]!;
 }
 return singleton;
}

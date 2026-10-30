import type {SupabaseClient} from "@supabase/supabase-js";
import type {IntegrationCaptureAssignment} from "./integration-assignment";
import {resolveTemporalZone} from "./temporal-zone";
import type {PdvTemporalSequence} from "./temporal-sequence";
export type IntegrationCaptureZone=Readonly<{version:1;zoneId:string;profileId:string;polygon:readonly {x:number;y:number}[]}>;
/** Only assignments already authorized for the authenticated Agent may resolve
 * geometry. Geometry never grants capture capability by itself. */
export async function loadIntegrationCaptureZones(admin:Pick<SupabaseClient,"from">,organizationId:string,assignments:Readonly<Record<string,IntegrationCaptureAssignment>>,env:Readonly<Record<string,string|undefined>>=process.env):Promise<Record<string,IntegrationCaptureZone>>{
 if(env.PDV_TEMPORAL_API_ENABLED!=="true"||env.PDV_LEGAL_PILOT_ORGANIZATION_ID!==organizationId)return {};
 const out:Record<string,IntegrationCaptureZone>={};
 for(const [cameraId,a] of Object.entries(assignments)){
  if(cameraId!==a.cameraId||a.organizationId!==organizationId||a.enabled!==true||Date.parse(a.expiresAt)<=Date.now())continue;
  const zone=await resolveTemporalZone(admin,{organizationId,cameraId,zoneId:a.zoneId} as PdvTemporalSequence);
  if(zone)out[cameraId]={version:1,zoneId:a.zoneId,profileId:zone.context.profileId,polygon:zone.polygon};
 }
 return out;
}

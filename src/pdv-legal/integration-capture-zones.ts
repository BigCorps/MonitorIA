import {isAuthorizedPdvTerminal} from "./authorized-terminals";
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

/** Multi-zone contract consumed only by Agents that explicitly implement
 * per-(camera,zone,terminal) activity watchers. Older Agents remain fail-closed.
 * Geometry is resolved from the active profile, never from client input. */
export type IntegrationCaptureSlot=Readonly<{assignment:IntegrationCaptureAssignment;zone:IntegrationCaptureZone}>;
export async function loadIntegrationCaptureSlots(
 admin:Pick<SupabaseClient,"from">,organizationId:string,
 groups:Readonly<Record<string,readonly IntegrationCaptureAssignment[]>>,
 env:Readonly<Record<string,string|undefined>>=process.env
):Promise<Record<string,IntegrationCaptureSlot[]>>{
 if(env.PDV_TEMPORAL_API_ENABLED!=="true"||env.PDV_LEGAL_PILOT_ORGANIZATION_ID!==organizationId)return {};
 const result:Record<string,IntegrationCaptureSlot[]>={};
 for(const [cameraId,assignments] of Object.entries(groups)){
  if(assignments.length<1||assignments.length>4)continue;
  const slots:IntegrationCaptureSlot[]=[];
  for(const a of assignments){
   if(cameraId!==a.cameraId||a.organizationId!==organizationId||a.enabled!==true||
      !Number.isFinite(Date.parse(a.expiresAt))||Date.parse(a.expiresAt)<=Date.now())continue;
   const zone=await resolveTemporalZone(admin,{organizationId,cameraId,zoneId:a.zoneId} as PdvTemporalSequence);
   if(zone)slots.push({assignment:a,zone:{version:1,zoneId:a.zoneId,profileId:zone.context.profileId,polygon:zone.polygon}});
  }
  // Partial permissions must never masquerade as complete multi-PDV coverage.
  if(slots.length===assignments.length)result[cameraId]=slots;
 }
 return result;
}

/** Only for legacy JPEG hints in /agent/config. The signed MP4 claim uses
 * the unfiltered assignment groups. Never split a multi-register camera. */
export function legacyJpegHints(
 platform:string|null|undefined,organizationId:string,
 groups:Record<string,IntegrationCaptureAssignment[]>,
 verified=process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,
){
 if(platform!=="linux")return groups;
 const hints={...groups};
 for(const [camera,entries] of Object.entries(groups)){
  const a=entries[0];
  if(entries.length!==1||!a||a.cameraId!==camera||a.organizationId!==organizationId)continue;
  if(!isAuthorizedPdvTerminal(verified,organizationId,a.branchId,a.terminalId))delete hints[camera];
 }
 return hints;
}

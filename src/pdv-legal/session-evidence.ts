import { createClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { isAuthorizedPdvTerminal } from "./authorized-terminals";
import { assessClipCoverage } from "./clip-coverage";

export type EvidenceDependencies={env:NodeJS.ProcessEnv;createUserClient:typeof createClient;createAdminClient:typeof createAdminClient};

/** RLS authorizes the session first; administrative reads are then scoped to its organization/camera/events. */
export async function loadPdvSessionEvidence(organizationId:string,sessionId:string,deps?:EvidenceDependencies){
  try {return await loadEvidence(organizationId,sessionId,deps);}catch{return null;}
}
async function loadEvidence(organizationId:string,sessionId:string,deps?:EvidenceDependencies){
  const env=deps?.env??process.env;
  if(env.PDV_LEGAL_PILOT_CONFIG_ENABLED!=="true"||env.PDV_LEGAL_PILOT_ORGANIZATION_ID!==organizationId||
     env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED!=="true"||env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED!=="true"||
     !/^[a-f0-9-]{36}$/i.test(sessionId))return null;
  const client=await (deps?.createUserClient??createClient)();
  const s=await client.from("operational_sessions").select("id,camera_id,started_at,ended_at,status")
    .eq("organization_id",organizationId).eq("id",sessionId).maybeSingle();
  if(s.error||!s.data)return null;
  const admin=(deps?.createAdminClient??createAdminClient)(),session=s.data;
  const binding=await admin.from("pdv_legal_camera_bindings").select("camera_id,branch_code,terminal_id,zone_id,status")
    .eq("organization_id",organizationId).eq("camera_id",session.camera_id).eq("status","draft").maybeSingle();
  const b=binding.data;
  if(binding.error||!b||b.branch_code!=="37766"||!isAuthorizedPdvTerminal(env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,organizationId,String(b.branch_code),String(b.terminal_id)))return null;
  const zone=await admin.from("camera_zones").select("id,camera_profile_id,polygon")
    .eq("organization_id",organizationId).eq("id",b.zone_id).maybeSingle();
  if(zone.error||!zone.data)return null;
  const profile=await admin.from("camera_profiles").select("id").eq("organization_id",organizationId)
    .eq("camera_id",session.camera_id).eq("id",zone.data.camera_profile_id).eq("is_active",true).maybeSingle();
  if(profile.error||!profile.data)return null;
  const chapters=await client.from("operational_session_events").select("event_id").eq("organization_id",organizationId).eq("session_id",sessionId).limit(201);
  if(chapters.error||!chapters.data||chapters.data.length>200)return null;
  const eventIds=chapters.data.map(c=>String(c.event_id));
  const now=new Date().toISOString();
  const events=eventIds.length?await client.from("events").select("id").eq("organization_id",organizationId)
    .eq("camera_id",session.camera_id).in("id",eventIds).is("deleted_at",null).gt("expires_at",now):{data:[],error:null};
  if(events.error||!events.data)return null;
  const allowed=events.data.map(e=>String(e.id));
  const assets=allowed.length?await client.from("storage_assets").select("id,event_id,content_sha256,expires_at")
    .eq("organization_id",organizationId).eq("camera_id",session.camera_id).in("event_id",allowed)
    .eq("kind","preserved_clip").eq("status","ready").is("deleted_at",null).limit(201):{data:[],error:null};
  if(assets.error||!assets.data||assets.data.length>200)return null;
  const retained=assets.data.filter(a=>!a.expires_at||Date.parse(String(a.expires_at))>Date.now());
  const requests=retained.length?await admin.from("clip_generation_requests")
    .select("storage_asset_id,clip_starts_at,clip_ends_at,metadata")
    .eq("organization_id",organizationId).eq("camera_id",session.camera_id).eq("status","ready")
    .in("storage_asset_id",retained.map(a=>String(a.id))).limit(201):{data:[],error:null};
  if(requests.error||!requests.data||requests.data.length>200)return null;
  const clips=retained.flatMap(a=>{
    const r=requests.data.filter(r=>r.storage_asset_id===a.id);
    if(r.length!==1)return [];
    return [{assetId:String(a.id),eventId:String(a.event_id),startedAt:String(r[0]!.clip_starts_at),endedAt:String(r[0]!.clip_ends_at),
      sha256:typeof a.content_sha256==="string"?a.content_sha256:null,timingVerified:false as const}];
  });
  return {organizationId,sessionId,cameraId:String(session.camera_id),zoneId:String(b.zone_id),branchId:"37766" as const,terminalId:String(b.terminal_id),
    startedAt:String(session.started_at),endedAt:session.ended_at?String(session.ended_at):null,zone:zone.data.polygon,
    clips,coverage:session.ended_at?assessClipCoverage(String(session.started_at),String(session.ended_at),clips):{status:"inconclusive" as const,reason:"session_open",gaps:[]}};
}

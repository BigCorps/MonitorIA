import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import type {OperationalSessionDetail} from "@/src/lib/operational-session-data";
import {rubiPanelConfig} from "./rubi-panel-config";
import {rubiLivePrincipal,rubiLiveCaptureScope} from "./rubi-visit-live-scope";
import {openRubiObservationStore} from "./rubi-visit-r2-catalog-store";
import {reviewObservationKey,reviewObservation,type ReviewScope,type ReviewEvent,type ReviewIngestion} from "./rubi-observation-review";
import {rubiStationObservation,type StationObservation} from "./rubi-station-evidence";
const LIMIT=32;
/** Existing authenticated period detail only; no list scans, new jobs,
 * signed visit, model calls, writes or storage URLs. */
export async function loadRubiReviewObservations(principal:string,org:string,session:OperationalSessionDetail):Promise<StationObservation[]>{
 try{
  if(process.env.MONITORIA_RUBI_SESSION_PANEL_ENABLED!=="true")return [];
  const c=rubiPanelConfig();if(!c)return [];
  const b=c.config.bindings,camera=c.config.scope[0].camera;
  if(org!==b.organizationId||session.siteId!==b.siteId||session.cameraId!==camera||session.chapters.length===0||session.chapters.length>LIMIT)return [];
  const pending=(reason:string):StationObservation[]=>{console.warn("rubi_period_observation_pending",reason);return [];};
  const signal=AbortSignal.timeout(18000);
  if(!await rubiLivePrincipal(org)(principal,signal))return pending("principal");
  const eventIds=[...new Set(session.chapters.map(x=>x.eventId))];
  if(eventIds.length!==session.chapters.length)return [];
  const user=await createClient();
  const now=new Date().toISOString();
  // Reopen only RLS-visible, unexpired canonical chapters in this session.
  const events=await user.from("events").select("id,organization_id,camera_id,profile_id,profile_version,analysis_job_id,started_at,ended_at,human_verdict")
   .eq("organization_id",org).eq("site_id",b.siteId).eq("camera_id",camera)
   .eq("profile_id",b.cameras[0].profileId).eq("operational_session_id",session.id)
   .in("id",eventIds).is("deleted_at",null).gt("expires_at",now).limit(LIMIT+1).abortSignal(signal);
  if(signal.aborted||events.error||!events.data||!events.data.length||events.data.length>LIMIT)return pending("events");
  const rows=events.data.filter(e=>typeof e.analysis_job_id==="string"&&typeof e.ended_at==="string"&&Number.isFinite(Date.parse(e.started_at)));
  const jobIds=[...new Set(rows.map(e=>e.analysis_job_id))];
  if(!jobIds.length||jobIds.length!==rows.length)return [];
  // The only elevated read is restricted to exact RLS-authorized jobs and
  // configured camera/agent. Read only timing, anchors and coverage, never the canonical result or model text.
  const admin=createAdminClient();
  const ing=await admin.from("event_ingestions")
   .select("analysis_job_id,agent_event_id,capture_session_id,started_at,ended_at,profile_revision:ordinary_result->>profileRevision,result_agent_event_id:ordinary_result->>eventId,station_reason:ordinary_result->>reason,station_resolution:ordinary_result->>resolution,station_anchors:ordinary_result->anchors,station_duration:ordinary_result->metrics->durationMs,station_qwen:ordinary_result->metrics->>qwen,station_calls:ordinary_result->metrics->qwenCalls,station_coverage:ordinary_result->metrics->coverage")
   .eq("organization_id",org).eq("camera_id",camera).eq("source_agent_id",b.cameras[0].agentId)
   .eq("status","completed").in("analysis_job_id",jobIds).limit(LIMIT+1).abortSignal(signal);
  if(signal.aborted||ing.error||!ing.data||ing.data.length>LIMIT)return pending("ingestion");
  const ingRows=ing.data;
  const scope:ReviewScope={scopeDigest:c.scopeDigest,organizationId:org,cameraId:camera,secondCameraId:c.config.scope[1].camera,profileId:b.cameras[0].profileId};
  const candidates=rows.flatMap(row=>{
   const matches=ingRows.filter(i=>i.analysis_job_id===row.analysis_job_id);
   if(matches.length!==1)return [];
   const v=matches[0];
   if(typeof v.profile_revision!=="string"||typeof v.result_agent_event_id!=="string"||typeof v.agent_event_id!=="string"||
    typeof v.capture_session_id!=="string"||typeof v.ended_at!=="string"||typeof row.ended_at!=="string"||
    typeof row.profile_version!=="number"||typeof row.analysis_job_id!=="string"||typeof row.profile_id!=="string")return [];
   const e:ReviewEvent={id:row.id,organizationId:row.organization_id,cameraId:row.camera_id,profileId:row.profile_id,profileVersion:row.profile_version,
    analysisJobId:row.analysis_job_id,startedAt:row.started_at,endedAt:row.ended_at};
   const i:ReviewIngestion={analysisJobId:row.analysis_job_id,agentEventId:v.agent_event_id,captureSessionId:v.capture_session_id,
    profileRevision:v.profile_revision,resultAgentEventId:v.result_agent_event_id,startedAt:v.started_at,endedAt:v.ended_at};
   const source=row.human_verdict===null&&v.station_reason==="market_review_pending"?{
    eventId:v.result_agent_event_id,profileRevision:v.profile_revision,reason:v.station_reason,
    resolution:v.station_resolution,anchors:v.station_anchors,
    metrics:{durationMs:v.station_duration,qwen:v.station_qwen,qwenCalls:v.station_calls,coverage:v.station_coverage},
   }:null;
   const key=reviewObservationKey(scope,e,i);return key?[{key,e,i,source,reviewed:row.human_verdict!==null}]:[];
  });
  if(!candidates.length||signal.aborted)return pending("tuple");
  // The current entitlement must cover the earliest candidate. All subsequent
  // candidates have real start/end times <= the parser's current clock.
  const first=Math.min(...candidates.map(v=>Date.parse(v.e.startedAt)));
  if(!await rubiLiveCaptureScope(c.config.scope,b,first,signal))return pending("live_scope");
  const storage=openRubiObservationStore(c.config.catalog,signal);if(!storage)return pending("storage_config");
  try{
   const result:StationObservation[]=[];
   // 4 parallel exact GETs, bounded, no prefix listing and no retries.
   for(let pos=0;pos<candidates.length&&!signal.aborted;pos+=4){
    const batch=await Promise.all(candidates.slice(pos,pos+4).map(async ({key,e,i,source,reviewed})=>{
     try{
      const row=await storage.store.read(key,signal);if(!row)return null;
      if(reviewed)return reviewObservation(row.body,scope,e,i);
      return rubiStationObservation(row.body,scope,e,i,source);
     }catch{return null;}
    }));
    for(const row of batch)if(row)result.push(row);
   }
   if(signal.aborted||!result.length||!await rubiLivePrincipal(org)(principal,signal))return pending("storage_or_parse");
   return result.sort((a,b)=>Date.parse(a.startedAt)-Date.parse(b.startedAt));
  }finally{storage.close();}
 }catch{return [];}
}

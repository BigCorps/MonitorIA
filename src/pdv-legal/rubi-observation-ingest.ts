import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {rubiPublicationConfig} from "./rubi-pair-publication-service";
import {rubiLiveCaptureScope} from "./rubi-visit-live-scope";
import {openRubiObservationStore} from "./rubi-visit-r2-catalog-store";
import {parseRubiObservation,persistRubiObservation,observationEventBounds,sameObservationEventBounds} from "./rubi-observation-wire";
type Grant=Parameters<typeof rubiPublicationConfig>[0];
export const rubiObservationEnabled=()=>process.env.MONITORIA_RUBI_OBSERVATION_INGEST_ENABLED==="true";
/** Same Onii daily bearer grant, explicit Rubi scope, no new token or client
 * selected bucket. Ingest is private and cannot publish or sign a visit. */
export async function handleRubiObservationIngest(grant:Grant,captureFrom:string,raw:string,outer:AbortSignal){
 if(!rubiObservationEnabled())return null;
 // Only bounded reason codes; never identifiers, timestamps, bodies or credentials.
 const pending=(reason:string)=>{console.warn("rubi_observation_pending",reason);return null;};
 const c=rubiPublicationConfig(grant),p=parseRubiObservation(raw);if(!c||!p)return pending(!c?"scope_config":"wire");
 const {config}=c,b=config.bindings;
 const admission=Date.parse(captureFrom);
 if(!Number.isSafeInteger(admission)||p.startMs<admission||p.organizationId!==b.organizationId||p.cameraId!==config.scope[0].camera||p.secondCameraId!==config.scope[1].camera||p.profileId!==b.cameras[0].profileId)return pending("scope_admission");
 const signal=AbortSignal.any([outer,AbortSignal.timeout(25000)]);
 const admin=createAdminClient();
 let rejected="storage_or_deadline";
 async function authorize(){
  rejected="gate_or_deadline";
  if(signal.aborted||!rubiObservationEnabled()||!rubiPublicationConfig(grant)||!p||!c)return false;
  // Exact previously ingested Agent/capture tuple, not temporal proximity.
  const r=await admin.from("event_ingestions")
   .select("analysis_job_id,started_at,ended_at")
   .eq("organization_id",b.organizationId).eq("camera_id",config.scope[0].camera)
   .eq("source_agent_id",b.cameras[0].agentId).eq("agent_event_id",p.agentEventId)
   .eq("capture_session_id",p.captureSessionId).eq("status","completed").limit(2).abortSignal(signal);
  const row=r.data?.[0];
  rejected="ingestion_tuple";
  if(signal.aborted||r.error||r.data?.length!==1||!row?.analysis_job_id)return false;
  rejected="sample_bounds";
  const bounds=observationEventBounds(p,row.started_at,row.ended_at,admission);
  if(!bounds)return false;
  // Recheck entitlement at the original event start, not a later sample.
  rejected="live_scope";
  if(!await rubiLiveCaptureScope(config.scope,b,bounds.startMs,signal))return false;
  const e=await admin.from("events").select("id,started_at,ended_at")
   .eq("organization_id",b.organizationId).eq("site_id",b.siteId).eq("camera_id",p.cameraId)
   .eq("profile_id",p.profileId).eq("profile_version",p.profileVersion).eq("analysis_job_id",row.analysis_job_id)
   .is("deleted_at",null).gt("expires_at",new Date().toISOString()).limit(2).abortSignal(signal);
  const item=e.data?.[0];
  rejected="canonical_event";
  if(signal.aborted||e.error||e.data?.length!==1||!item||!sameObservationEventBounds(bounds,item.started_at,item.ended_at))return false;
  rejected="storage_or_deadline";
  return true;
 }
 const storage=openRubiObservationStore(c.catalog,signal,true);
 try{
  if(!storage)return pending("storage_config");
  const result=await persistRubiObservation(raw,p,c.scopeDigest,storage.store,authorize,signal);
  return result??pending(rejected);
 }catch{return pending(rejected);}finally{storage?.close();}
}

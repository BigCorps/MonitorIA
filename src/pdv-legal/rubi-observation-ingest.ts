import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {rubiPublicationConfig} from "./rubi-pair-publication-service";
import {rubiLiveCaptureScope} from "./rubi-visit-live-scope";
import {openRubiObservationStore} from "./rubi-visit-r2-catalog-store";
import {parseRubiObservation,persistRubiObservation} from "./rubi-observation-wire";
type Grant=Parameters<typeof rubiPublicationConfig>[0];
export const rubiObservationEnabled=()=>process.env.MONITORIA_RUBI_OBSERVATION_INGEST_ENABLED==="true";
/** Same Onii daily bearer grant, explicit Rubi scope, no new token or client
 * selected bucket. Ingest is private and cannot publish or sign a visit. */
export async function handleRubiObservationIngest(grant:Grant,captureFrom:string,raw:string,outer:AbortSignal){
 if(!rubiObservationEnabled())return null;
 const c=rubiPublicationConfig(grant),p=parseRubiObservation(raw);if(!c||!p)return null;
 const {config}=c,b=config.bindings;
 const admission=Date.parse(captureFrom);
 if(!Number.isSafeInteger(admission)||p.startMs<admission||p.organizationId!==b.organizationId||p.cameraId!==config.scope[0].camera||p.secondCameraId!==config.scope[1].camera||p.profileId!==b.cameras[0].profileId)return null;
 const signal=AbortSignal.any([outer,AbortSignal.timeout(25000)]);
 const admin=createAdminClient();
 async function authorize(){
  if(signal.aborted||!rubiObservationEnabled()||!rubiPublicationConfig(grant)||!p||!c)return false;
  if(!await rubiLiveCaptureScope(config.scope,b,p.startMs,signal))return false;
  // Exact previously ingested Agent/capture tuple, not temporal proximity.
  const r=await admin.from("event_ingestions")
   .select("analysis_job_id,started_at,ended_at")
   .eq("organization_id",b.organizationId).eq("camera_id",config.scope[0].camera)
   .eq("source_agent_id",b.cameras[0].agentId).eq("agent_event_id",p.agentEventId)
   .eq("capture_session_id",p.captureSessionId).eq("status","completed").limit(2).abortSignal(signal);
  const row=r.data?.[0];
  if(signal.aborted||r.error||r.data?.length!==1||!row?.analysis_job_id||typeof row.started_at!=="string"||Date.parse(row.started_at)!==p.startMs||!row.ended_at||Date.parse(row.ended_at)!==p.endMs)return false;
  const e=await admin.from("events").select("id,started_at,ended_at")
   .eq("organization_id",b.organizationId).eq("site_id",b.siteId).eq("camera_id",p.cameraId)
   .eq("profile_id",p.profileId).eq("profile_version",p.profileVersion).eq("analysis_job_id",row.analysis_job_id)
   .is("deleted_at",null).gt("expires_at",new Date().toISOString()).limit(2).abortSignal(signal);
  const item=e.data?.[0];
  return !signal.aborted&&!e.error&&e.data?.length===1&&!!item&&typeof item.started_at==="string"&&typeof item.ended_at==="string"&&Date.parse(item.started_at)===p.startMs&&Date.parse(item.ended_at)===p.endMs;
 }
 const storage=openRubiObservationStore(c.catalog,signal,true);
 try{return storage?await persistRubiObservation(raw,p,c.scopeDigest,storage.store,authorize,signal):null;}
 catch{return null;}finally{storage?.close();}
}

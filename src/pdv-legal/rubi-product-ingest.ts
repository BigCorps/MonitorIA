import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {rubiPublicationConfig} from "./rubi-pair-publication-service";
import {rubiLiveCaptureScope} from "./rubi-visit-live-scope";
import {rubiObservationEnabled} from "./rubi-observation-ingest";
import {openRubiObservationStore,openRubiProductStore} from "./rubi-visit-r2-catalog-store";
import {reviewObservationKey} from "./rubi-observation-review";
import {rubiDoorAnchor} from "./rubi-exit-trail";
import {doorProductContext,hasDistinctFrames,sameProductAnchor,matchesProductAnchor,persistProduct,productContext,productRequest,productSample,PRODUCT_START} from "./rubi-product-review";

type Grant=Parameters<typeof rubiPublicationConfig>[0];

// Same daily grant. No URLs, sale IDs, tenant selection or uploaded pictures.
// A bounded eligibility probe lets the VM skip out-of-period or completed jobs.
export async function handleRubiProduct(grant:Grant,captureFrom:string,captureUntil:string,raw:string,outer:AbortSignal,door=false){
 const c=rubiPublicationConfig(grant),input=productRequest(raw);
 if(!c||!input||!rubiObservationEnabled())return null;
 const a=input.anchor,{config}=c,b=config.bindings;
 const signal=AbortSignal.any([outer,AbortSignal.timeout(25000)]);
 const db=createAdminClient(),camera=config.scope[0].camera,org=b.organizationId;
 const scope={scopeDigest:c.scopeDigest,organizationId:org,cameraId:camera,secondCameraId:config.scope[1].camera,profileId:b.cameras[0].profileId};
 const from=Math.max(Date.parse(captureFrom),PRODUCT_START),until=Date.parse(captureUntil),at=Date.parse(a.capturedAt);
 const eligible=()=>from<=at-1000&&at+1000<=Math.min(until,Date.now())&&at-1000>=Date.now()-30*3600000;
 if(!eligible()||signal.aborted)return null;

 async function resolve(){
  const ing=await db.from("event_ingestions")
   .select("analysis_job_id,started_at,ended_at,profile_id:analysis_context->>profileId,profile_version:analysis_context->profileVersion,profile_revision:analysis_context->>ordinaryProfileRevision,profile_camera:analysis_context->cameraProfile->>cameraId,goals:analysis_context->cameraProfile->monitoringGoals,zones:analysis_context->cameraProfile->zones")
   .eq("organization_id",org).eq("camera_id",camera).eq("source_agent_id",b.cameras[0].agentId)
   .eq("agent_event_id",a.agentEventId).eq("capture_session_id",a.captureSessionId).eq("status","completed")
   .eq("ordinary_result->>eventId",a.agentEventId).eq("ordinary_result->>profileRevision",a.profileRevision)
   .limit(2).abortSignal(signal);
  const v=ing.data?.[0];
  if(ing.error||ing.data?.length!==1||!v?.analysis_job_id||!v.ended_at||
     !(from<=Date.parse(v.started_at)&&Date.parse(v.ended_at)<=until))return null;
  const i={agentEventId:a.agentEventId,captureSessionId:a.captureSessionId,profileRevision:a.profileRevision,
    analysisJobId:v.analysis_job_id,resultAgentEventId:a.agentEventId,startedAt:v.started_at,endedAt:v.ended_at};
  const result=await db.from("events").select("id,started_at,ended_at,operational_session_id,expires_at,human_verdict")
   .eq("organization_id",org).eq("site_id",b.siteId).eq("camera_id",camera).eq("profile_id",scope.profileId)
   .eq("profile_version",6).eq("analysis_job_id",i.analysisJobId).is("deleted_at",null)
   .gt("expires_at",new Date().toISOString()).limit(2).abortSignal(signal);
  const r=result.data?.[0];
  if(result.error||result.data?.length!==1||!r?.ended_at||!r.operational_session_id||(door&&r.human_verdict!==null))return null;
  const e={id:r.id,organizationId:org,cameraId:camera,profileId:scope.profileId,profileVersion:6,
    analysisJobId:i.analysisJobId,startedAt:r.started_at,endedAt:r.ended_at};
  const key=reviewObservationKey(scope,e,i),session=r.operational_session_id;
  if(!key)return null;
  const [s,link]=await Promise.all([
   db.from("operational_sessions").select("started_at,ended_at").eq("id",session).eq("organization_id",org)
    .eq("site_id",b.siteId).eq("camera_id",camera).in("status",["completed","closed_by_inactivity"])
    .in("session_type",["customer_service","visitor_stay"]).abortSignal(signal).maybeSingle(),
   db.from("operational_session_events").select("event_id").eq("organization_id",org)
    .eq("session_id",session).eq("event_id",e.id).abortSignal(signal).maybeSingle(),
  ]);
  if(s.error||!s.data?.ended_at||link.error||!link.data||signal.aborted)return null;
  const start=Date.parse(s.data.started_at),end=Date.parse(s.data.ended_at);
  if(!(from<=start&&start<=at-1000&&at+1000<=end&&end<=Math.min(until,Date.now())))return null;
  const frozen=door?{cameraId:v.profile_camera,profileId:v.profile_id,profileVersion:v.profile_version,
    profileRevision:v.profile_revision,monitoringGoals:v.goals,zones:v.zones}:null;
  return {key,e,i,session,start,end,frozen,expires:Date.parse(r.expires_at)};
 }
 const tuple=await resolve();
 if(!tuple||signal.aborted)return null;
 const live=async()=>{
  if(signal.aborted||!eligible()||!rubiObservationEnabled()||rubiPublicationConfig(grant)?.scopeDigest!==scope.scopeDigest)return false;
  const deadline=await rubiLiveCaptureScope(config.scope,b,Math.min(tuple.start,Date.parse(tuple.e.startedAt)),signal);
  return !!deadline&&Math.min(tuple.expires,deadline)>Date.now()&&!signal.aborted;
 };
 if(!await live())return null;
 const obs=openRubiObservationStore(config.catalog,signal),products=openRubiProductStore(c.catalog,signal,true);
 try{
  if(!obs||!products)return null;
  const parent=await obs.store.read(tuple.key,signal);
  if(!parent)return null;
  const ctx=productContext(parent.body,scope,tuple.e,tuple.i,tuple.session);
  if(!ctx||!matchesProductAnchor(a,ctx))return null;
  const authorize=async()=>{
   const current=await resolve();
   if(!current||JSON.stringify(current)!==JSON.stringify(tuple)||!await live())return false;
   return (await obs.store.read(tuple.key,signal))?.body===parent.body&&eligible()&&tuple.expires>Date.now();
  };
  if(door){
   const original=await products.store.read(ctx.key,signal);
   const probe=(anchor:ReturnType<typeof rubiDoorAnchor>,recorded=false)=>({ok:true,kind:"door_probe",recorded,anchor,sourceRelease:false});
   if(!original)return "probe" in input&&!signal.aborted?probe(null):null;
   const primary=productRequest(original.body),sample=productSample(original.body,ctx);
   if(!primary||"probe" in primary||!sample||sample.atMs-1000<tuple.start||sample.atMs+1000>tuple.end||
      ("probe" in input&&!sameProductAnchor(a,primary.anchor)))return null;
   const next=rubiDoorAnchor(ctx,tuple.frozen,original.body);
   if(!next||Date.parse(next.capturedAt)-1000<tuple.start||Date.parse(next.capturedAt)+1000>tuple.end)
    return "probe" in input?probe(null):null;
   const follow=doorProductContext(ctx,original.body);
   if("probe" in input){
    const prev=await products.store.read(follow.key,signal);
    if(signal.aborted||tuple.expires<=Date.now())return null;
    if(prev){
     const saved=productRequest(prev.body);
     if(!saved||"probe" in saved||!sameProductAnchor(next,saved.anchor)||!productSample(prev.body,follow)||
        !hasDistinctFrames(original.body,prev.body))return null;
    }
    return probe(next,!!prev);
   }
   if(!sameProductAnchor(a,next)||!hasDistinctFrames(original.body,raw))return null;
   const stillCurrent=async()=>await authorize()&&(await products.store.read(ctx.key,signal))?.body===original.body;
   return await persistProduct(raw,follow,products.store,stillCurrent,signal);
  }
  if("probe" in input){
   const prev=await products.store.read(ctx.key,signal);
   if(signal.aborted||tuple.expires<=Date.now()||(prev&&!productSample(prev.body,ctx)))return null;
   return {ok:true,kind:"product_probe",recorded:!!prev,sourceRelease:false};
  }
  return await persistProduct(raw,ctx,products.store,authorize,signal);
 }finally{obs?.close();products?.close();}
}

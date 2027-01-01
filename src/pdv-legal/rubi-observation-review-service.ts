import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import type {OperationalSessionDetail} from "@/src/lib/operational-session-data";
import {rubiPanelConfig} from "./rubi-panel-config";
import {rubiLivePrincipal,rubiLiveCaptureScope} from "./rubi-visit-live-scope";
import {productContext,productReading,PRODUCT_START,doorProductContext,hasDistinctFrames} from "./rubi-product-review";
import {rubiDoorAnchor,rubiExitTrail} from "./rubi-exit-trail";
import {openRubiProductStore,openRubiObservationStore} from "./rubi-visit-r2-catalog-store";
import {reviewObservationKey,reviewObservation,type ReviewScope,type ReviewEvent,type ReviewIngestion} from "./rubi-observation-review";
import {rubiStationObservation,type StationObservation} from "./rubi-station-evidence";
import {reviewSequences,type DetailObservation,type ReviewSequence} from "./rubi-product-continuity";
const LIMIT=32;
type Parent=NonNullable<ReturnType<typeof productContext>>&{eventId:string};
/** Existing authenticated period detail only; no list scans, new jobs,
 * signed visit, model calls, writes or storage URLs. */
export async function loadRubiReviewObservations(principal:string,org:string,session:OperationalSessionDetail):Promise<(DetailObservation&{sequence?:ReviewSequence})[]>{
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
  const events=await user.from("events").select("id,organization_id,camera_id,profile_id,profile_version,analysis_job_id,started_at,ended_at,expires_at,human_verdict")
   .eq("organization_id",org).eq("site_id",b.siteId).eq("camera_id",camera)
   .eq("profile_id",b.cameras[0].profileId).eq("operational_session_id",session.id)
   .in("id",eventIds).is("deleted_at",null).gt("expires_at",now).limit(LIMIT+1).abortSignal(signal);
  if(signal.aborted||events.error||!events.data||!events.data.length||events.data.length>LIMIT)return pending("events");
  const rows=events.data.filter(e=>typeof e.analysis_job_id==="string"&&typeof e.ended_at==="string"&&Number.isFinite(Date.parse(e.started_at)));
  const jobIds=[...new Set(rows.map(e=>e.analysis_job_id))];
  if(!jobIds.length||jobIds.length!==rows.length)return [];
  // Only exact RLS-authorized chapters and this configured camera/agent.
  // Use the original receipt and the geometry frozen for this analysis.
  const admin=createAdminClient();
  const ing=await admin.from("event_ingestions")
   .select("id,analysis_job_id,agent_event_id,capture_session_id,started_at,ended_at,profile_revision:ordinary_result->>profileRevision,result_agent_event_id:ordinary_result->>eventId,station_reason:ordinary_result->>reason,station_resolution:ordinary_result->>resolution,station_anchors:ordinary_result->anchors,station_duration:ordinary_result->metrics->durationMs,station_qwen:ordinary_result->metrics->>qwen,station_calls:ordinary_result->metrics->qwenCalls,station_coverage:ordinary_result->metrics->coverage,profile_id:analysis_context->>profileId,profile_version:analysis_context->profileVersion,profile_revision_frozen:analysis_context->>ordinaryProfileRevision,profile_camera:analysis_context->cameraProfile->>cameraId,goals:analysis_context->cameraProfile->monitoringGoals,zones:analysis_context->cameraProfile->zones")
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
   const gesture=v.station_reason==="qwen_supported_candidate"&&v.station_resolution==="qwen"&&
    v.station_qwen==="completed"&&v.station_calls===1;
   const source=row.human_verdict===null&&(v.station_reason==="market_review_pending"||gesture)?{
    eventId:v.result_agent_event_id,profileRevision:v.profile_revision,reason:v.station_reason,
    resolution:v.station_resolution,anchors:v.station_anchors,
    metrics:{durationMs:v.station_duration,qwen:v.station_qwen,qwenCalls:v.station_calls,coverage:v.station_coverage},
   }:null;
   const ingestion=gesture&&source&&typeof v.id==="string"?v.id:null;
   const frozen={cameraId:v.profile_camera,profileId:v.profile_id,profileVersion:v.profile_version,
    profileRevision:v.profile_revision_frozen,monitoringGoals:v.goals,zones:v.zones};
   const key=reviewObservationKey(scope,e,i);return key?[{key,e,i,source,ingestion,frozen,expires:Date.parse(row.expires_at),reviewed:row.human_verdict!==null}]:[];
  });
  if(!candidates.length||signal.aborted)return pending("tuple");
  // The current entitlement must cover the earliest candidate. All subsequent
  // candidates have real start/end times <= the parser's current clock.
  const first=Math.min(...candidates.map(v=>Date.parse(v.e.startedAt)));
  const deadline=await rubiLiveCaptureScope(c.config.scope,b,first,signal);
  if(!deadline||deadline<=Date.now()||signal.aborted)return pending("live_scope");
  // Only a completed native Qwen candidate justifies the extra projection.
  // Keep the frozen geography and witness arrays private to the validator.
  // Do not load the prompt, event summary, staff profiles or source imagery.
  const ids=candidates.flatMap(x=>x.ingestion?[x.ingestion]:[]);
  const cues=new Map<string,unknown>();
  if(ids.length&&!signal.aborted){
   try{
    const details=await admin.from("event_ingestions")
     .select("id,analysis_job_id,agent_event_id,capture_session_id,ordinary_mode,mode:analysis_context->>ordinaryMode,fallback:analysis_context->>ordinaryFallbackReason,profile_id:analysis_context->>profileId,profile_version:analysis_context->profileVersion,profile_revision:analysis_context->>ordinaryProfileRevision,profile_camera:analysis_context->cameraProfile->>cameraId,goals:analysis_context->cameraProfile->monitoringGoals,zones:analysis_context->cameraProfile->zones,primary_type:ordinary_result->canonical->>primaryEventType,review:ordinary_result->canonical->requiresReview,reasons:ordinary_result->canonical->reviewReasons,tags:ordinary_result->canonical->tags,people:ordinary_result->canonical->people,objects:ordinary_result->canonical->objects,relations:ordinary_result->canonical->entityRelations,observations:ordinary_result->canonical->observations")
     .eq("organization_id",org).eq("camera_id",camera).eq("source_agent_id",b.cameras[0].agentId)
     .eq("status","completed").eq("ordinary_result->>reason","qwen_supported_candidate")
     .eq("ordinary_result->>resolution","qwen").in("id",ids).limit(ids.length)
     .abortSignal(AbortSignal.any([signal,AbortSignal.timeout(3000)]));
    if(!details.error)for(const d of details.data??[]){
     const x=candidates.find(v=>v.ingestion===d.id);
     if(!x?.source||d.analysis_job_id!==x.e.analysisJobId||d.agent_event_id!==x.i.agentEventId||
        d.capture_session_id!==x.i.captureSessionId||d.mode!==d.ordinary_mode)continue;
     cues.set(x.key,{...x.source,frozen:{mode:d.mode,fallback:d.fallback,profileId:d.profile_id,
      profileVersion:d.profile_version,profileRevision:d.profile_revision,cameraId:d.profile_camera,
      monitoringGoals:d.goals,zones:d.zones},canonical:{primaryEventType:d.primary_type,tags:d.tags,
      requiresReview:d.review,reviewReasons:d.reasons,people:d.people,objects:d.objects,
      entityRelations:d.relations,observations:d.observations}});
    }
   }catch{/* Optional gesture data cannot suppress a valid detector record. */}
  }
  if(signal.aborted||deadline<=Date.now())return pending("live_scope");
  const storage=openRubiObservationStore(c.config.catalog,signal);if(!storage)return pending("storage_config");
  try{
   const result:DetailObservation[]=[];
   const readings=new Map<string,NonNullable<ReturnType<typeof productReading>>[]>();
   const start=Date.parse(session.startedAt),end=Date.parse(session.endedAt);
   const parents=new Map<string,{ctx:Parent;item:DetailObservation;eligible:boolean}>();
   // 4 parallel exact GETs, bounded, no prefix listing and no retries.
   for(let pos=0;pos<candidates.length&&!signal.aborted;pos+=4){
    const batch=await Promise.all(candidates.slice(pos,pos+4).map(async ({key,e,i,source,reviewed,expires,frozen})=>{
     try{
      if(!(Math.min(deadline,expires)>Date.now())||signal.aborted)return null;
      const row=await storage.store.read(key,signal);if(!row)return null;
      const item:DetailObservation|null=reviewed?reviewObservation(row.body,scope,e,i):rubiStationObservation(row.body,scope,e,i,cues.get(key)??source);
      if(item&&e.profileVersion===6&&Date.parse(e.startedAt)>=PRODUCT_START)try{
       const bound=productContext(row.body,scope,e,i,session.id);
       if(bound){
        const ctx={...bound,eventId:e.id};
        const eligible=!reviewed&&!!item.doorWindows?.length&&start<=ctx.from&&ctx.until<=end&&
         start<=Date.parse(item.startedAt)&&Date.parse(item.endedAt)<=end&&candidates.filter(x=>x.key===key).length===1;
        parents.set(e.id,{ctx,item,eligible});
        // A gesture followed by a sustained approach can stand on its own,
        // even if the product store is unavailable. It supplies no count.
        if(eligible){
         const trail=rubiExitTrail(ctx,frozen,item);
         if(trail)item.trail=trail;
        }
       }
      }catch{/* Optional metadata must not hide this detector observation. */}
      return item;
     }catch{return null;}
    }));
    for(const row of batch)if(row)result.push(row);
   }
   // Optional, bounded read of separate metadata. Failure here must not
   // invalidate the original observation or confer any fiscal status.
   if(parents.size&&!signal.aborted){
    const deadlineProduct=AbortSignal.any([signal,AbortSignal.timeout(3500)]);
    const products=openRubiProductStore(c.config.catalog,deadlineProduct);
    if(products)try{
     const followups:(()=>Promise<void>)[]=[];
     for(let pos=0;pos<candidates.length&&!deadlineProduct.aborted;pos+=4){
      await Promise.all(candidates.slice(pos,pos+4).map(async ({e,expires,frozen})=>{
       try{
        const parent=parents.get(e.id);
        if(!parent||deadlineProduct.aborted||!(Math.min(deadline,expires)>Date.now()))return;
        const {ctx,item,eligible}=parent;
        const saved=await products.store.read(ctx.key,deadlineProduct);
        if(!saved||deadlineProduct.aborted)return;
        const reading=productReading(saved.body,ctx);
        if(!reading)return;
        const {sample}=reading;
        if(!sample||!(start<=sample.atMs-1000&&sample.atMs+1000<=end))return;
        item.product=sample;
        readings.set(e.id,[reading]);
        if(!eligible||sample.hands===null)return;
        const trail=rubiExitTrail(ctx,frozen,item,saved.body);
        if(!trail)return;
        item.trail=trail;
        if(trail.handsAtMs===null||trail.doorHands!==null)return;
        followups.push(async ()=>{
         try{
          if(deadlineProduct.aborted||!(Math.min(deadline,expires)>Date.now()))return;
          if(!rubiDoorAnchor(ctx,frozen,saved.body))return;
          const follow=await products.store.read(doorProductContext(ctx,saved.body).key,deadlineProduct);
          if(!follow||deadlineProduct.aborted||!hasDistinctFrames(saved.body,follow.body))return;
          const checked=rubiExitTrail(ctx,frozen,item,saved.body,follow.body);
          if(checked&&checked.doorHands!==null){
           const door=productReading(follow.body,ctx);
           if(door){readings.get(e.id)?.push(door);item.trail=checked;}
          }
         }catch{/* Keep the approach and primary reading without a door count. */}
        });
       }catch{/* Unavailable or invalid evidence leaves counts unknown. */}
      }));
     }
     // Prioritize all first readings. Each eligible event gets at most one
     // additional exact GET under the same deadline and concurrency limit.
     for(let pos=0;pos<followups.length&&!deadlineProduct.aborted;pos+=4)
      await Promise.all(followups.slice(pos,pos+4).map(read=>read()));
    }finally{products.close();}
   }
   if(signal.aborted||!result.length||!await rubiLivePrincipal(org)(principal,signal))return pending("storage_or_parse");
   const at=Date.now();
   if(signal.aborted||deadline<=at)return pending("live_scope");
   return reviewSequences(result.filter(r=>candidates.some(x=>x.e.id===r.eventId&&x.expires>at))
    .sort((a,b)=>Date.parse(a.startedAt)-Date.parse(b.startedAt)),readings,start,end);
  }finally{storage.close();}
 }catch{return [];}
}

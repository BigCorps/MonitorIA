import type {SupabaseClient} from "@supabase/supabase-js";
import {createVisualJobSpec,visualJobSpecDigest} from "./visual-job-spec";
import {storedSaleForConference} from "./stored-sale";
import {enqueueAuthorizedVisualCandidate} from "./visual-producer";
import {isAuthorizedPdvTerminal} from "./authorized-terminals";
import type {VisualQueueRpc} from "./visual-queue";
export type DiscoveryCalibration={calibration:{source:"measured";measuredAt:string;clockOffsetSeconds:number;uncertaintyMs:number};direction:"left-to-right"|"right-to-left"|"top-to-bottom"|"bottom-to-top";clipTimings:{assetId:string;sha256:string;clipStartedAt:string;source:"observed_calibrated_pts"}[]};
export type VisualDiscoveryDependencies={enabled:boolean;organizationId:string;authorizationReference:string;terminalInventory:string|undefined;admin:SupabaseClient;rpc:VisualQueueRpc;loadCalibration:(cameraId:string,zoneId:string,branchId:string,terminalId:string,assetIds:readonly string[])=>Promise<DiscoveryCalibration|null>;signal:AbortSignal;now?:()=>number};
/** Closed retained periods are candidates, never assumed to be complete purchases.
 * Approved calibration and observed PTS are mandatory; requested clip times are unused. */
export async function discoverVisualJob(deps:VisualDiscoveryDependencies){
 if(!deps.enabled)return {status:"off" as const};
 const org=deps.organizationId,db=deps.admin,now=(deps.now??Date.now)();
 if(!/^[a-f0-9-]{36}$/i.test(org)||!deps.authorizationReference||deps.signal.aborted)return {status:"unavailable" as const};
 const q=(table:string)=>db.from(table);
 try{
  const sessions=await q("operational_sessions").select("id,camera_id,started_at,ended_at").eq("organization_id",org).not("ended_at","is",null).gte("started_at",new Date(now-86400000).toISOString()).order("started_at",{ascending:false}).limit(20).abortSignal(deps.signal);
  if(sessions.error||!sessions.data)throw new Error();
  for(const s of sessions.data){
   if(deps.signal.aborted)throw new Error();
   const start=Date.parse(s.started_at),end=Date.parse(s.ended_at);
   if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>1800000)continue;
   const existing=await q("pdv_visual_jobs").select("id,revision,state,input_digest").eq("organization_id",org).eq("session_id",s.id).limit(4).abortSignal(deps.signal);
   if(existing.error)throw new Error();
   const previous=existing.data??[];
   if(previous.length>=3||previous.some(j=>!["done","exhausted"].includes(j.state)||!Number.isInteger(j.revision)||j.revision<1||j.revision>3))continue;
   const revision=previous.length?Math.max(...previous.map(j=>j.revision))+1:1;if(revision>3)continue;
   const [binding,rights,connection]=await Promise.all([
    q("pdv_legal_camera_bindings").select("branch_code,terminal_id,zone_id").eq("organization_id",org).eq("camera_id",s.camera_id).eq("status","draft").abortSignal(deps.signal).maybeSingle(),
    q("camera_entitlements").select("monitoring_allowed,capture_ends_at").eq("organization_id",org).eq("camera_id",s.camera_id).abortSignal(deps.signal).maybeSingle(),
    q("pdv_legal_connections").select("status").eq("organization_id",org).abortSignal(deps.signal).maybeSingle(),
   ]);
   if([binding,rights,connection].some(r=>r.error))throw new Error();
   const b=binding.data;if(!b||b.branch_code!=="37766"||connection.data?.status!=="paused"||!rights.data?.monitoring_allowed||rights.data.capture_ends_at&&!(Date.parse(rights.data.capture_ends_at)>now)||!isAuthorizedPdvTerminal(deps.terminalInventory,org,b.branch_code,b.terminal_id))continue;
   const terminalBindings=await q("pdv_legal_camera_bindings").select("camera_id").eq("organization_id",org).eq("branch_code",b.branch_code).eq("terminal_id",b.terminal_id).eq("status","draft").limit(2).abortSignal(deps.signal);
   if(terminalBindings.error)throw new Error();if(terminalBindings.data?.length!==1||terminalBindings.data[0].camera_id!==s.camera_id)continue;
   const [zone,chapters]=await Promise.all([
    q("camera_zones").select("camera_profile_id,polygon").eq("organization_id",org).eq("id",b.zone_id).abortSignal(deps.signal).maybeSingle(),
    q("operational_session_events").select("event_id").eq("organization_id",org).eq("session_id",s.id).limit(201).abortSignal(deps.signal),
   ]);
   if(zone.error||chapters.error)throw new Error();if(!zone.data||!chapters.data?.length||chapters.data.length>200)continue;
   const profile=await q("camera_profiles").select("id").eq("organization_id",org).eq("camera_id",s.camera_id).eq("id",zone.data.camera_profile_id).eq("is_active",true).abortSignal(deps.signal).maybeSingle();
   if(profile.error)throw new Error();if(!profile.data)continue;
   const events=await q("events").select("id").eq("organization_id",org).eq("camera_id",s.camera_id).in("id",chapters.data.map(x=>x.event_id)).is("deleted_at",null).gt("expires_at",new Date(now).toISOString()).limit(201).abortSignal(deps.signal);
   if(events.error)throw new Error();if(!events.data?.length||events.data.length>200)continue;
   const assets=await q("storage_assets").select("id,content_sha256,expires_at").eq("organization_id",org).eq("camera_id",s.camera_id).in("event_id",events.data.map(e=>e.id)).eq("kind","preserved_clip").eq("status","ready").eq("bucket","event-clips").is("deleted_at",null).limit(13).abortSignal(deps.signal);
   if(assets.error)throw new Error();if(!assets.data?.length||assets.data.length>12||assets.data.some(a=>!/^[a-f0-9]{64}$/.test(a.content_sha256??"")||a.expires_at&&!(Date.parse(a.expires_at)>now)))continue;
   const approved=await deps.loadCalibration(s.camera_id,b.zone_id,b.branch_code,b.terminal_id,assets.data.map(a=>a.id));
   if(!approved||approved.clipTimings.length!==assets.data.length||approved.clipTimings.some(c=>assets.data!.find(a=>a.id===c.assetId)?.content_sha256!==c.sha256))continue;
   const from=new Date(start-1200000).toISOString(),to=new Date(end+1200000).toISOString();
   const [sales,adjacent]=await Promise.all([
    q("pdv_legal_sale_records").select("sale_id,branch_code,terminal_id,opened_at,received_at,reversed_at,has_item_cancellation,is_reversed,has_payment_record,total_amount,cancelled_amount,registered_units,cancelled_units").eq("organization_id",org).eq("branch_code",b.branch_code).eq("terminal_id",b.terminal_id).or(`and(received_at.gte.${from},received_at.lte.${to}),and(received_at.is.null,opened_at.gte.${from},opened_at.lte.${to})`).limit(501).abortSignal(deps.signal),
    q("operational_sessions").select("id,started_at,ended_at").eq("organization_id",org).eq("camera_id",s.camera_id).lte("started_at",to).or(`ended_at.gte.${from},ended_at.is.null`).limit(201).abortSignal(deps.signal),
   ]);
   if(sales.error||adjacent.error)throw new Error();if(!sales.data||sales.data.length>500||!adjacent.data||adjacent.data.length>200)continue;
   const items=sales.data.length?await q("pdv_legal_sale_items").select("sale_id,sale_reference,product_code,quantity,is_cancelled,moved_at,cancelled_at").eq("organization_id",org).eq("branch_code",b.branch_code).eq("terminal_id",b.terminal_id).in("sale_id",sales.data.map(x=>x.sale_id)).limit(12501).abortSignal(deps.signal):{data:[],error:null};
   if(items.error)throw new Error();if(!items.data||items.data.length>12500)continue;
   const normalized=sales.data.map(row=>storedSaleForConference(row,items.data!.filter(i=>i.sale_id===row.sale_id)));
   const candidate={revision,calibration:approved.calibration,clipTimings:approved.clipTimings,manifest:{version:1,organizationId:org,sessionId:s.id,cameraId:s.camera_id,zoneId:b.zone_id,branchId:b.branch_code,terminalId:b.terminal_id,authorizationReference:deps.authorizationReference,startedAt:s.started_at,endedAt:s.ended_at,deadline:new Date(now+3600000).toISOString(),clockOffsetSeconds:approved.calibration.clockOffsetSeconds,clockUncertaintyMs:approved.calibration.uncertaintyMs,unitsComparable:false,sessionWindowComplete:false,direction:approved.direction,zone:zone.data!.polygon,sessions:adjacent.data!.map(a=>({id:a.id,startedAt:a.started_at,endedAt:a.ended_at??a.started_at})),clips:approved.clipTimings.map(c=>({assetId:c.assetId,sha256:c.sha256,clipStartedAt:c.clipStartedAt,filePath:`/AUTHORIZED/${c.assetId}.mp4`})),sales:normalized}};
   const digest=visualJobSpecDigest(createVisualJobSpec(candidate.manifest,approved.clipTimings));
   if(previous.some(j=>j.input_digest===digest))continue;
   return await enqueueAuthorizedVisualCandidate({enabled:true,organizationId:org,rpc:deps.rpc,now:()=>now,discoverAuthorized:async()=>candidate});
  }
  return {status:"not_ready" as const};
 }catch{return {status:"unavailable" as const};}
}

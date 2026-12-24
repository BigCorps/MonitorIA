import { agentAuthFailure } from "@/src/lib/agent-auth-availability";
import {clipSamplingHint} from "@/src/pdv-legal/clip-sampling-hint";
import {loadAdaptiveVideoBounds} from "@/src/pdv-legal/adaptive-video-profile";
import { measured, markIdle } from "@/src/lib/origin-meter-5a";
import {randomUUID} from "node:crypto";
import {after,NextResponse,type NextRequest} from "next/server";
import {authenticateAgent} from "@/src/lib/agent-auth";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadIntegrationAssignmentGroups} from "@/src/pdv-legal/integration-assignment";
import {buildPdvSaleClipRows,PDV_SALE_CLIP_SOURCE_WINDOW_MS} from "@/src/pdv-legal/sale-clip-plan";
import {PDV_NORMAL_CLIP_ATTEMPTS,PDV_CLOUD_CLIP_ATTEMPTS,pdvCloudClipCanRetry,pdvCloudClipRetryDelayMs,PDV_UPLOADED_CLIP_ATTEMPTS,PDV_UPLOADED_RECOVERY_WINDOW_MS,pdvClipRetryDelayMs,recoverableUploadedMp4,selectPdvRecoveryCandidates} from "@/src/pdv-legal/sale-clip-recovery";
import {loadLocalPdvCaptureGrants,buildLocalPdvQueueRows,localGrantMatches} from "@/src/pdv/local-receipt-clip-queue";
import {consumeRateLimit,rateLimitHeaders} from "@/src/lib/rate-limit";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
const bucket="pdv-sale-clips";
const unavailable=()=>NextResponse.json({ok:false,error:"pdv_clip_unavailable"},{status:404,headers:{"Cache-Control":"private, no-store"}});
const response=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
type Binding=Readonly<{cameraId:string;zoneId:string;branchCode:string;terminalId:string}>;
/**
 * A sale is the work order: no dependence on motion detection or periodic
 * activity caps. Each claimed MP4 belongs to one fiscal sale + POS zone.
 * The database is private and only the authenticated Agent can see its jobs.
 */
export async function GET(request:NextRequest){
  return measured(4,request,()=>handleMeasured(request));
}

async function handleMeasured(request:NextRequest){
 const pollStartedAt=Date.now();
 if(process.env.PDV_SALE_CLIPS_ENABLED!=="true"||process.env.PDV_TEMPORAL_API_ENABLED!=="true")return unavailable();
 const agent=await authenticateAgent(request).catch(agentAuthFailure);
 if (agent instanceof Response) return agent;
 if(!agent)return response({ok:false,error:"unauthorized"},401);
 try{
  const limit=await consumeRateLimit({scope:"pdv-sale-clip-poll",subject:agent.id,limit:30,windowSeconds:60});
  if(!limit.allowed)return NextResponse.json({ok:false,error:"too_many_requests"},{status:429,headers:{...rateLimitHeaders(limit),"Cache-Control":"private, no-store"}});
 }catch{return response({ok:false,error:"unavailable"},503);}
 const admin=createAdminClient(),now=Date.now(),nowIso=new Date(now).toISOString();
 try{
  const links=await admin.from("agent_cameras").select("camera_id").eq("agent_id",agent.id)
    .eq("enabled",true).limit(33);
  if(links.error||!links.data||links.data.length>32)return unavailable();
  if(!links.data.length){markIdle(request);return response({ok:true,request:null});}
  const ids=links.data.map(link=>String(link.camera_id)).filter(id=>uuid.test(id));
  if(ids.length!==links.data.length)return unavailable();
  const scopedIds=agent.androidAuthorization ? ids.filter(id=>agent.androidAuthorization!.cameraIds.includes(id)) : ids;
  if(!scopedIds.length){markIdle(request);return response({ok:true,request:null});}
  const cameraRows=await admin.from("cameras").select("id").eq("organization_id",agent.organizationId)
    .eq("site_id",agent.siteId).in("id",scopedIds).limit(33);
  if(cameraRows.error||!cameraRows.data)return unavailable();
  const validIds=cameraRows.data.map(c=>String(c.id));
  if(!validIds.length){markIdle(request);return response({ok:true,request:null});}
  const groups=await loadIntegrationAssignmentGroups(admin,agent.organizationId,validIds);
  const authorized:Binding[]=[];
  for(const [cameraId,assignments] of Object.entries(groups))for(const a of assignments){
    if(a.organizationId!==agent.organizationId||a.cameraId!==cameraId)continue;
    authorized.push({cameraId,zoneId:a.zoneId,branchCode:a.branchId,terminalId:a.terminalId.toUpperCase()});
  }
  // Only an explicitly compatible Windows worker may receive local receipt jobs.
  // The old Agent and all Android/PDV Legal behavior remain unchanged.
  const local=agent.androidMode||request.headers.get("x-monitoria-pdv-local-receipts")!=="1"?[]:
    await loadLocalPdvCaptureGrants(admin,{organizationId:agent.organizationId,agentId:agent.id,cameraIds:validIds},now);
  if(!authorized.length&&!local.length){markIdle(request);return response({ok:true,request:null});}
  const cloudWorker=agent.platform==="linux"?await admin.from("pdv_local_inference_workers").select("camera_id").eq("agent_id",agent.id).eq("organization_id",agent.organizationId).eq("enabled",true).maybeSingle():null;
  if(cloudWorker?.error)return response({ok:false,error:"unavailable"},503);
  const cloudCamera=cloudWorker?.data&&validIds.includes(cloudWorker.data.camera_id)?cloudWorker.data.camera_id:null;
  if(authorized.length){
  // Only sales the fiscal integration has ALREADY written. No receipt items,
  // customer identity, card details or provider credentials are transmitted.
  const sales=await admin.from("pdv_legal_sale_records")
    .select("branch_code,terminal_id,sale_id,opened_at,received_at,registered_units,cancelled_units")
    .eq("organization_id",agent.organizationId)
    .in("branch_code",[...new Set(authorized.map(a=>a.branchCode))])
    .gte("received_at",new Date(now-PDV_SALE_CLIP_SOURCE_WINDOW_MS).toISOString())
    .lte("received_at",new Date(now-2000).toISOString())
    .order("received_at",{ascending:false}).limit(150);
  if(sales.error||!sales.data)return unavailable();
  const created=buildPdvSaleClipRows(agent.organizationId,sales.data,
    authorized.map(binding=>({...binding,agentId:agent.id,cloudMinuteWindow:binding.cameraId===cloudCamera})),now);
  if(created.length){
    const insert=await admin.from("pdv_sale_clips").upsert(created,{
      onConflict:"organization_id,branch_code,terminal_id,sale_id,part_index,local_module_id",ignoreDuplicates:true,
    });
    if(insert.error)return unavailable();
  }

  }
  if(local.length){
    const rows=await buildLocalPdvQueueRows(admin,local,now);
    if(rows.length){
      const insert=await admin.from("pdv_sale_clips").upsert(rows,{
        onConflict:"organization_id,branch_code,terminal_id,sale_id,part_index,local_module_id",ignoreDuplicates:true,
      });
      if(insert.error)return unavailable();
    }
  }
  // Cleanup can wait until a PDV poll has returned its current work.
  // Keep the existing inline reaping order for other Agent channels.
  const pdvAndroid=agent.androidMode==="pdv";
  const isCloud=(row:{camera_id:string;local_module_id:string|null})=>!!cloudCamera&&row.camera_id===cloudCamera&&!row.local_module_id;
  const maintainClaims=async()=>{
    const budget=AbortSignal.timeout(6000);
    const expired=await admin.from("pdv_sale_clips").select("id,attempts,camera_id,local_module_id,requested_start_at")
      .eq("organization_id",agent.organizationId).eq("agent_id",agent.id)
      .in("camera_id",validIds).eq("status","claimed").lt("lease_expires_at",nowIso)
      .order("lease_expires_at",{ascending:true}).limit(32).abortSignal(budget);
    if(expired.error)return false;
    // Cloud capture is scoped to the exact enabled inference worker.
    // Preserve the last diagnostic and use the remaining source window.
    const cloudExpired=(expired.data??[]).filter(isCloud);
    for(const row of cloudExpired){
      const attempts=Number(row.attempts),retry=pdvCloudClipCanRetry(attempts,row.requested_start_at,now,PDV_SALE_CLIP_SOURCE_WINDOW_MS,"lease_expired");
      const result=await admin.from("pdv_sale_clips").update({status:retry?"retry":"unavailable",claim_token:null,lease_expires_at:null,next_attempt_at:new Date(now+pdvCloudClipRetryDelayMs(attempts)).toISOString(),updated_at:nowIso,error_code:"lease_expired"}).eq("id",row.id).eq("organization_id",agent.organizationId).eq("agent_id",agent.id).eq("status","claimed").eq("attempts",attempts).lt("lease_expires_at",nowIso).abortSignal(budget);
      if(result.error)return false;
    }
    // Group by attempt so each receipt keeps its original retry deadline.
    const groups=new Map<number,string[]>();
    for(const row of (expired.data??[]).filter(row=>!isCloud(row))){
      const attempts=Number(row.attempts);
      const key=Math.min(attempts,PDV_NORMAL_CLIP_ATTEMPTS);
      const ids=groups.get(key)??[];ids.push(row.id);groups.set(key,ids);
    }
    for(const [attempts,ids] of groups){
      const exhausted=attempts>=PDV_NORMAL_CLIP_ATTEMPTS;
      const update=admin.from("pdv_sale_clips").update({
        status:exhausted?"unavailable":"retry",claim_token:null,lease_expires_at:null,
        next_attempt_at:new Date(now+pdvClipRetryDelayMs(attempts)).toISOString(),updated_at:nowIso,
        error_code:exhausted?"retry_exhausted":"lease_expired",
      }).eq("organization_id",agent.organizationId).eq("agent_id",agent.id).in("id",ids)
        .eq("status","claimed").lt("lease_expires_at",nowIso);
      const result=await (exhausted?update.gte("attempts",attempts):update.eq("attempts",attempts))
        .abortSignal(budget);
      if(result.error)return false;
    }

    const exhaustedRows=admin.from("pdv_sale_clips").update({status:"unavailable",claim_token:null,lease_expires_at:null,
      updated_at:nowIso,error_code:"retry_exhausted"})
      .eq("organization_id",agent.organizationId).eq("agent_id",agent.id).in("camera_id",validIds)
      .in("status",["pending","retry"]).gte("attempts",PDV_NORMAL_CLIP_ATTEMPTS);
    const exhaustedResult=await (cloudCamera?exhaustedRows.or("camera_id.neq."+cloudCamera+",local_module_id.not.is.null"):exhaustedRows).abortSignal(budget);
    if(exhaustedResult.error)return false;
    if(cloudCamera){
      const cloudExhausted=await admin.from("pdv_sale_clips").update({status:"unavailable",claim_token:null,lease_expires_at:null,updated_at:nowIso}).eq("organization_id",agent.organizationId).eq("agent_id",agent.id).eq("camera_id",cloudCamera).is("local_module_id",null).in("status",["pending","retry"]).gte("attempts",PDV_CLOUD_CLIP_ATTEMPTS).abortSignal(budget);
      if(cloudExhausted.error)return false;
    }
    await admin.from("pdv_sale_clips").update({status:"unavailable",claim_token:null,lease_expires_at:null,
      updated_at:nowIso,error_code:"source_expired_before_capture"})
      .eq("organization_id",agent.organizationId).eq("agent_id",agent.id).in("camera_id",validIds)
      .in("status",["pending","retry"]).lt("requested_start_at",new Date(now-PDV_SALE_CLIP_SOURCE_WINDOW_MS).toISOString())
      .abortSignal(budget);
    return true;
  };
  // Authorized fiscal Agents already have a bounded source window and a
  // fenced claim. Reaping old leases must not delay delivery of a fresh job.
  // The maintenance predicates only mutate expired claims or ineligible rows.
  const deferMaintenance=!!cloudCamera||(agent.platform==="win32"&&local.length>0);
  if(pdvAndroid)after(maintainClaims);
  else if(deferMaintenance)after(async()=>{
    try{if(!await maintainClaims())console.warn("pdv_clip_maintenance_deferred");}
    catch{console.warn("pdv_clip_maintenance_deferred");}
  });
  else if(!await maintainClaims())return unavailable();

  // The scoped policy throttles pre-session recovery and retires repeated
  // assembly failures only when no MP4 is known in Storage.
  let sessionStarts:Record<string,string>={};
  let oldRecoveryAllowed=false;
  if(pdvAndroid){
    const policy=await admin.rpc("android_pdv_sale_recovery_policy",{
      p_agent_id:agent.id,p_organization_id:agent.organizationId,p_site_id:agent.siteId,p_camera_ids:validIds,
    }).abortSignal(AbortSignal.timeout(4000));
    if(!policy.error&&policy.data&&typeof policy.data==="object"&&!Array.isArray(policy.data)){
      const value=policy.data as {sessions?:unknown;oldRecoveryAllowed?:unknown};
      if(value.sessions&&typeof value.sessions==="object"&&!Array.isArray(value.sessions))
        sessionStarts=Object.fromEntries(Object.entries(value.sessions).filter((entry):entry is [string,string]=>validIds.includes(entry[0])&&typeof entry[1]==="string"&&Number.isFinite(Date.parse(entry[1]))));
      oldRecoveryAllowed=value.oldRecoveryAllowed===true&&Object.keys(sessionStarts).length>0;
    }
    // A policy failure must not stop the normal recent queue or return 5xx.
  }
  const pendingQuery=admin.from("pdv_sale_clips")
    .select("id,camera_id,zone_id,branch_code,terminal_id,sale_id,local_module_id,part_index,part_count,requested_start_at,requested_end_at,estimated_start,status,attempts")
    .eq("organization_id",agent.organizationId).eq("agent_id",agent.id)
    .in("camera_id",validIds).in("status",["pending","retry"]).lte("next_attempt_at",nowIso)
    .gt("expires_at",nowIso)
    .gte("requested_start_at",new Date(now-PDV_SALE_CLIP_SOURCE_WINDOW_MS).toISOString())
    .order(pdvAndroid||local.length>0?"requested_end_at":"requested_start_at",{ascending:!(pdvAndroid||local.length>0)}).limit(8).abortSignal(AbortSignal.timeout(5000));
  const pending=await (cloudCamera?pendingQuery.or("attempts.lt."+PDV_NORMAL_CLIP_ATTEMPTS+",and(camera_id.eq."+cloudCamera+",local_module_id.is.null,attempts.lt."+PDV_CLOUD_CLIP_ATTEMPTS+")"):pendingQuery.lt("attempts",PDV_NORMAL_CLIP_ATTEMPTS));
  if(pending.error||!pending.data)return unavailable();
  const isAuthorized=(item:typeof pending.data[number])=>item.local_module_id?localGrantMatches(local,item):authorized.some(a=>a.cameraId===item.camera_id&&a.zoneId===item.zone_id&&a.branchCode===item.branch_code&&a.terminalId===String(item.terminal_id).toUpperCase());
  // Old pre-restart parts are a separate, throttled recovery class.
  const candidates=selectPdvRecoveryCandidates(pending.data.filter(isAuthorized),pdvAndroid,sessionStarts,oldRecoveryAllowed);
  // A finalized local MP4 can survive the 35-minute source ring. Only the
  // PDV Android channel may re-attempt an old, already uploaded object.
  // New sales always go first; never reset attempts or fabricate a ready clip.
  if(!candidates.length&&pdvAndroid&&oldRecoveryAllowed){
    const recovery=await admin.from("pdv_sale_clips")
      .select("id,camera_id,zone_id,branch_code,terminal_id,sale_id,local_module_id,part_index,part_count,requested_start_at,requested_end_at,estimated_start,status,attempts")
      .eq("organization_id",agent.organizationId).eq("agent_id",agent.id).in("camera_id",validIds)
      .eq("status","unavailable").in("error_code",["retry_exhausted","source_expired_before_capture","video_assembly_failed_after_restart"])
      .gte("attempts",1).lt("attempts",PDV_UPLOADED_CLIP_ATTEMPTS)
      .gte("requested_start_at",new Date(now-PDV_UPLOADED_RECOVERY_WINDOW_MS).toISOString())
      .lte("next_attempt_at",nowIso).gt("expires_at",nowIso)
      .order("requested_start_at",{ascending:false}).limit(4);
    if(recovery.error)return unavailable();
    for(const item of recovery.data??[]){
      if(!isAuthorized(item))continue;
      const path=agent.organizationId+"/"+item.camera_id+"/"+item.id+".mp4";
      const uploaded=await admin.storage.from(bucket).info(path);
      if(!uploaded.error&&recoverableUploadedMp4(uploaded.data)){candidates.push(item);break;}
      // Avoid hammering storage for an object that was never uploaded.
      await admin.from("pdv_sale_clips").update({next_attempt_at:new Date(now+10*60000).toISOString()})
        .eq("id",item.id).eq("organization_id",agent.organizationId).eq("agent_id",agent.id)
        .eq("status","unavailable").eq("attempts",item.attempts).lte("next_attempt_at",nowIso);
    }
  }
  for(const item of candidates){
    if(!isAuthorized(item))continue;
    const localWindows=!!item.local_module_id&&agent.platform==="win32";
    // Only already-authorized receipt Windows and explicitly enrolled Linux inference workers.
    const preflight=localWindows||isCloud(item);
    const storagePath=agent.organizationId+"/"+item.camera_id+"/"+item.id+".mp4";
    const prepareUpload=()=>Promise.all([
      admin.storage.from(bucket).createSignedUploadUrl(storagePath,{upsert:true}),
      admin.storage.from("pdv-sale-frames").createSignedUploadUrl(
        agent.organizationId+"/"+item.camera_id+"/"+item.id+".jpg",{upsert:true}),
    ]);
    // These fiscal Agents poll with a 15-second deadline. A storage failure or a slow server
    // response before delivery must not consume one of five capture attempts.
    if(preflight&&Date.now()-pollStartedAt>=11000)return response({ok:false,error:"storage_unavailable"},503);
    const prepared=preflight?await prepareUpload():null;
    if(prepared&&(prepared[0].error||!prepared[0].data?.signedUrl||prepared[1].error||!prepared[1].data?.signedUrl)){
      console.warn(localWindows?"pdv_local_clip_sign_failed":"pdv_cloud_clip_sign_failed",{requestId:item.id,attempts:item.attempts});
      await admin.from("pdv_sale_clips").update({next_attempt_at:new Date(Date.now()+30000).toISOString(),error_code:"sign_failed",updated_at:new Date().toISOString()})
        .eq("id",item.id).eq("organization_id",agent.organizationId).eq("agent_id",agent.id).eq("status",item.status).eq("attempts",item.attempts).abortSignal(AbortSignal.timeout(2000));
      return response({ok:false,error:"storage_unavailable"},503);
    }
    if(preflight&&Date.now()-pollStartedAt>=11000)return response({ok:false,error:"storage_unavailable"},503);
    const claimToken=randomUUID(),lease=new Date(Date.now()+5*60000).toISOString();
    const claimed=await admin.from("pdv_sale_clips").update({status:"claimed",claim_token:claimToken,
      lease_expires_at:lease,attempts:Number(item.attempts)+1,updated_at:nowIso})
      .eq("organization_id",agent.organizationId).eq("agent_id",agent.id)
      .eq("id",item.id).eq("status",item.status).eq("attempts",item.attempts).lte("next_attempt_at",nowIso).gt("expires_at",nowIso)
      .select("id").abortSignal(AbortSignal.timeout(preflight?3000:10000)).maybeSingle();
    if(claimed.error||!claimed.data)continue;
    const [signed,preview]=prepared??await prepareUpload();
    if(signed.error||!signed.data?.signedUrl||preview.error||!preview.data?.signedUrl){
      await admin.from("pdv_sale_clips").update({status:item.status==="unavailable"?"unavailable":"retry",claim_token:null,
        lease_expires_at:null,next_attempt_at:new Date(now+(isCloud(item)?pdvCloudClipRetryDelayMs(Number(item.attempts)+1):pdvClipRetryDelayMs(Number(item.attempts)+1))).toISOString(),
        error_code:item.status==="unavailable"?"retry_exhausted":"sign_failed",updated_at:nowIso}).eq("id",item.id).eq("claim_token",claimToken);
      return response({ok:false,error:"storage_unavailable"},503);
    }
    const durationSeconds=(Date.parse(item.requested_end_at)-Date.parse(item.requested_start_at))/1000;
    const sampling=await clipSamplingHint(agent.androidMode?null:request.headers.get("x-monitoria-mp4-sampling"),
      isCloud(item),localWindows,item.attempts,async()=>{
       if(!item.local_module_id)return false;
       const scope={organizationId:agent.organizationId,cameraId:item.camera_id,sessionId:item.id,
        zoneId:item.zone_id,branchId:item.branch_code,terminalId:item.terminal_id,
        startedAt:item.requested_start_at,endedAt:item.requested_end_at,
        localReceipt:{provider:"syndata" as const,moduleId:item.local_module_id,saleId:item.sale_id}};
       const signal=AbortSignal.timeout(430);
       const [bounds,prior,reservation]=await Promise.all([
        loadAdaptiveVideoBounds(admin,scope),
        admin.from("pdv_temporal_sessions").select("session_id").eq("organization_id",scope.organizationId).eq("session_id",item.id).abortSignal(signal).maybeSingle(),
        admin.from("pdv_temporal_upload_reservations").select("session_id").eq("organization_id",scope.organizationId).eq("session_id",item.id).abortSignal(signal).maybeSingle()
       ]);
       return !!bounds&&!prior.error&&!prior.data&&!reservation.error&&!reservation.data;
      },11000-(Date.now()-pollStartedAt));
    return response({ok:true,request:{...sampling,requestId:item.id,claimToken,cameraId:item.camera_id,
      organizationId:agent.organizationId,
      branchCode:item.branch_code,terminalId:item.terminal_id,zoneId:item.zone_id,
      ...(item.local_module_id?{localReceipt:{provider:"syndata",moduleId:item.local_module_id,saleId:item.sale_id}}:{}),
      partIndex:item.part_index,partCount:item.part_count,estimatedStart:item.estimated_start,
      clipStartsAt:item.requested_start_at,clipEndsAt:item.requested_end_at,durationSeconds,
      signedUrl:signed.data.signedUrl,previewSignedUrl:preview.data.signedUrl}});
  }
  {markIdle(request);return response({ok:true,request:null});}
 }catch{return response({ok:false,error:"pdv_clip_unavailable"},503);}
}

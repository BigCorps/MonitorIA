import { agentAuthFailure } from "@/src/lib/agent-auth-availability";
import { measured } from "@/src/lib/origin-meter-5a";
import {NextResponse,type NextRequest} from "next/server";
import {z} from "zod";
import {authenticateAgent} from "@/src/lib/agent-auth";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {PDV_SALE_CLIP_SOURCE_WINDOW_MS} from "@/src/pdv-legal/sale-clip-plan";
import {PDV_NORMAL_CLIP_ATTEMPTS,pdvClipRetryDelayMs,pdvCloudClipCanRetry,pdvCloudClipRetryDelayMs} from "@/src/pdv-legal/sale-clip-recovery";
import {recoverPdvUploadedClip,type UploadedClipRow} from "@/src/pdv-legal/uploaded-clip-recovery";
import {loadLocalPdvCaptureGrants,localGrantMatches} from "@/src/pdv/local-receipt-clip-queue";
import {loadIntegrationAssignmentGroups} from "@/src/pdv-legal/integration-assignment";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=90;
const bucket="pdv-sale-clips";
const bodySchema=z.object({
 claimToken:z.string().uuid(),status:z.enum(["ready","failed"]),
 byteSize:z.number().int().min(0).max(100*1024*1024),
 contentSha256:z.string().regex(/^[a-f0-9]{64}$/).nullable(),
 previewByteSize:z.number().int().min(0).max(524288),
 previewSha256:z.string().regex(/^[a-f0-9]{64}$/).nullable(),
 visualSubmitted:z.boolean(),
 actualDurationSeconds:z.number().positive().max(200).nullable(),
 errorCode:z.string().regex(/^[a-z0-9_]{1,60}$/).nullable().optional(),
}).strict();
const response=(v:unknown,status=200)=>NextResponse.json(v,{status,headers:{"Cache-Control":"private, no-store"}});
/** Completion cannot attach an arbitrary file to an arbitrary receipt.
 * It must match a live lease and the Agent's current camera/zone permission. */
export async function POST(request:NextRequest,{params}:{params:Promise<{requestId:string}>}){
  return measured(12,request,()=>handleMeasured(request,{params}));
}

async function handleMeasured(request:NextRequest,{params}:{params:Promise<{requestId:string}>}){
 if(process.env.PDV_SALE_CLIPS_ENABLED!=="true")return response({ok:false,error:"unavailable"},404);
 const agent=await authenticateAgent(request).catch(agentAuthFailure);
 if (agent instanceof Response) return agent;
 if(!agent)return response({ok:false,error:"unauthorized"},401);
 const {requestId}=await params;if(!z.string().uuid().safeParse(requestId).success)return response({ok:false,error:"invalid_request"},400);
 let body:unknown;try{body=await request.json();}catch{return response({ok:false,error:"invalid_json"},400);}
 const parsed=bodySchema.safeParse(body);if(!parsed.success)return response({ok:false,error:"invalid_completion"},400);
 const v=parsed.data,admin=createAdminClient();
 try{
  const found=await admin.from("pdv_sale_clips")
    .select("id,status,organization_id,camera_id,zone_id,branch_code,terminal_id,local_module_id,agent_id,claim_token,lease_expires_at,attempts,requested_start_at,requested_end_at,updated_at,expires_at")
    .eq("id",requestId).eq("organization_id",agent.organizationId).eq("agent_id",agent.id).maybeSingle();
  if(found.error||!found.data)return response({ok:false,error:"not_found"},404);
  const row=found.data;
  if(row.status==="ready"&&v.status==="ready")return response({ok:true,duplicate:true});
  if(row.status!=="claimed"||row.claim_token!==v.claimToken||
     Date.parse(row.lease_expires_at??"")<=Date.now())return response({ok:false,error:"claim_expired"},409);
  if(agent.androidAuthorization&&!agent.androidAuthorization.cameraIds.includes(String(row.camera_id)))
    return response({ok:false,error:"binding_changed"},403);
  const links=await admin.from("agent_cameras").select("camera_id").eq("agent_id",agent.id)
    .eq("camera_id",row.camera_id).eq("enabled",true).maybeSingle();
  if(links.error||!links.data)return response({ok:false,error:"camera_unavailable"},404);
  if(row.local_module_id){
   const local=agent.androidMode?[]:await loadLocalPdvCaptureGrants(admin,{organizationId:agent.organizationId,agentId:agent.id,cameraIds:[row.camera_id]});
   if(!localGrantMatches(local,row))return response({ok:false,error:"binding_changed"},409);
  }else{
  const groups=await loadIntegrationAssignmentGroups(admin,agent.organizationId,[row.camera_id]);
  if(!(groups[row.camera_id]??[]).some(a=>a.zoneId===row.zone_id&&a.branchId===row.branch_code&&a.terminalId===String(row.terminal_id).toUpperCase()))return response({ok:false,error:"binding_changed"},409);
  }
  const path=agent.organizationId+"/"+row.camera_id+"/"+requestId+".mp4";
  const duration=(Date.parse(row.requested_end_at)-Date.parse(row.requested_start_at))/1000;
  if(v.status==="ready"){
    const integrity=v.contentSha256&&v.previewSha256&&v.previewByteSize>=1024&&v.byteSize>=10000&&v.actualDurationSeconds!==null&&
      v.actualDurationSeconds+Math.max(2,Math.min(5,duration*.06))>=duration&&
      v.actualDurationSeconds/duration>=.94;
    if(!integrity)return response({ok:false,error:"incomplete_video"},422);
    const [object,preview]=await Promise.all([
      admin.storage.from(bucket).info(path),
      admin.storage.from("pdv-sale-frames").info(
        agent.organizationId+"/"+row.camera_id+"/"+requestId+".jpg"),
    ]);
    if(object.error||!object.data||Number(object.data.size)!==v.byteSize||
      String(object.data.contentType??"").split(";")[0]!=="video/mp4"||
      preview.error||!preview.data||Number(preview.data.size)!==v.previewByteSize||
      String(preview.data.contentType??"").split(";")[0]!=="image/jpeg")
      return response({ok:false,error:"media_not_uploaded"},409);
    const completed=await admin.from("pdv_sale_clips").update({
      status:"ready",claim_token:null,lease_expires_at:null,
      byte_size:v.byteSize,content_sha256:v.contentSha256,
      preview_byte_size:v.previewByteSize,preview_sha256:v.previewSha256,
      visual_submitted:v.visualSubmitted,
      ...(!v.visualSubmitted?{
        analysis_state:"inconclusive",
        analysis_summary:"A análise automática não foi recebida. Confira o vídeo original.",
        analysis_saved_at:new Date().toISOString(),
      }:{}),
      actual_duration_seconds:v.actualDurationSeconds,
      error_code:null,ready_at:new Date().toISOString(),updated_at:new Date().toISOString(),
    }).eq("id",requestId).eq("claim_token",v.claimToken).eq("status","claimed").select("id").maybeSingle();
    if(completed.error||!completed.data)return response({ok:false,error:"completion_conflict"},409);
    return response({ok:true,status:"ready"});
  }
  // Android has already uploaded the MP4 when preview delivery fails.
  // Validate actual bytes and acknowledge the video independently; never
  // bypass the live claim or accept a guessed duration or checksum.
  const linuxRecovery=agent.platform==="linux"&&!row.local_module_id&&
    (v.errorCode==="video_preview_upload_failed"||v.errorCode==="pdv_sale_capture_failed"||Number(row.attempts)>=PDV_NORMAL_CLIP_ATTEMPTS);
  const linuxWorker=agent.platform==="linux"&&!row.local_module_id?await admin.from("pdv_local_inference_workers").select("agent_id")
    .eq("organization_id",agent.organizationId).eq("agent_id",agent.id).eq("camera_id",row.camera_id).eq("enabled",true).maybeSingle():null;
  if(linuxWorker?.error)return response({ok:false,error:"storage_unavailable"},503);
  const cloudCapture=!!linuxWorker?.data;
  if(((agent.androidMode==="pdv"&&v.errorCode==="video_preview_upload_failed")||
      (linuxRecovery&&!linuxWorker?.error&&!!linuxWorker?.data))&&await recoverPdvUploadedClip(admin,row as UploadedClipRow,v.claimToken))
    return response({ok:true,status:"ready"});
  const attempts=Number(row.attempts),errorCode=v.errorCode??"agent_capture_failed",now=Date.now();
  const unavailable=cloudCapture?!pdvCloudClipCanRetry(attempts,row.requested_start_at,now,PDV_SALE_CLIP_SOURCE_WINDOW_MS,errorCode):attempts>=PDV_NORMAL_CLIP_ATTEMPTS;
  if(cloudCapture)console.warn("pdv_cloud_capture_failure",{requestId,attempts,errorCode,terminal:unavailable});
  const localWindows=!!row.local_module_id&&agent.platform==="win32";
  if(localWindows)console.warn("pdv_local_capture_failure",{requestId,attempts,errorCode,terminal:unavailable});
  const completed=await admin.from("pdv_sale_clips").update({
    status:unavailable?"unavailable":"retry",claim_token:null,lease_expires_at:null,
    next_attempt_at:new Date(now+(cloudCapture?pdvCloudClipRetryDelayMs(attempts):pdvClipRetryDelayMs(attempts))).toISOString(),
    error_code:unavailable&&!cloudCapture&&!localWindows?"retry_exhausted":errorCode,updated_at:new Date().toISOString(),
  }).eq("id",requestId).eq("claim_token",v.claimToken).eq("status","claimed").select("id").maybeSingle();
  if(completed.error||!completed.data)return response({ok:false,error:"completion_conflict"},409);
  return response({ok:true,status:unavailable?"unavailable":"retry"});
 }catch{return response({ok:false,error:"storage_unavailable"},503);}
}

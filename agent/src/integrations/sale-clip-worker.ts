import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {rm,readFile,stat} from "node:fs/promises";
import {createHash} from "node:crypto";
import {resolveFfmpeg} from "../ffmpeg.js";
import {uploadPdvSequence} from "./sequence-upload.js";
import type {IntegrationCaptureScope} from "./authorization.js";
import path from "node:path";
import {activeTimeline} from "../v102/timeline.js";
import {requestAgentJsonV102} from "../v102/api.js";
import {uploadClipToSignedUrl} from "../api.js";
import {resolveFfprobe} from "../discovery/binaries.js";
import {fiscalClipCache,type FiscalClipCache} from "./fiscal-clip-cache.js";

const exec=promisify(execFile);
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export type PdvSaleClipRequest=Readonly<{
 requestId:string;claimToken:string;cameraId:string;zoneId:string;
 branchCode:string;terminalId:string;partIndex:number;partCount:number;
 /** Explicit local receipt identity; absent for the unchanged PDV Legal v1 route. */
 localReceipt?:Readonly<{provider:"syndata";moduleId:string;saleId:string}>;
 organizationId?:string;
 sampleFromMp4?:"worker"|"server";
 clipStartsAt:string;clipEndsAt:string;durationSeconds:number;signedUrl:string;previewSignedUrl:string;
}>;
export function validPdvSaleClipRequest(raw:unknown):raw is PdvSaleClipRequest{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return false;
 const v=raw as Record<string,unknown>;
 if(![v.requestId,v.claimToken,v.cameraId,v.zoneId].every(x=>typeof x==="string"&&uuid.test(x)))return false;
 const local=v.localReceipt;
 let terminalValid=typeof v.terminalId==="string"&&/^[a-f0-9]{12}$/i.test(v.terminalId);
 if(local!==undefined){
  if(!local||typeof local!=="object"||Array.isArray(local))return false;
  const identity=local as Record<string,unknown>;
  if(Object.keys(identity).length!==3||identity.provider!=="syndata"||
     typeof identity.moduleId!=="string"||!uuid.test(identity.moduleId)||
     typeof identity.saleId!=="string"||!/^\d{1,120}$/.test(identity.saleId))return false;
  terminalValid=typeof v.terminalId==="string"&&/^[1-9]\d{0,9}$/.test(v.terminalId)&&typeof v.organizationId==="string"&&uuid.test(v.organizationId);
 }
 const duration=Date.parse(String(v.clipEndsAt))-Date.parse(String(v.clipStartsAt));
 return typeof v.branchCode==="string"&&/^[1-9]\d{0,9}$/.test(v.branchCode)&&
 terminalValid&&
 typeof v.partIndex==="number"&&typeof v.partCount==="number"&&
 Number.isInteger(v.partIndex)&&Number.isInteger(v.partCount)&&
 Number(v.partIndex)>=0&&Number(v.partIndex)<Number(v.partCount)&&
 Number(v.partCount)>=1&&Number(v.partCount)<=8&&
 Number.isFinite(duration)&&duration>0&&duration<=180000&&
 typeof v.durationSeconds==="number"&&Math.abs(v.durationSeconds-duration/1000)<.01&&
 typeof v.signedUrl==="string"&&/^https:\/\//.test(v.signedUrl)&&
 typeof v.previewSignedUrl==="string"&&/^https:\/\//.test(v.previewSignedUrl);
}
export async function probePdvSaleVideo(filePath:string){
 const ffprobe=await resolveFfprobe();
 const {stdout}=await exec(ffprobe,["-v","error","-select_streams","v:0",
  "-show_entries","format=duration,format_name:stream=codec_name,width,height",
  "-of","json",filePath],{timeout:15000,maxBuffer:65536,windowsHide:true});
 const raw=JSON.parse(stdout) as {format?:{duration?:string;format_name?:string};streams?:{codec_name?:string;width?:number;height?:number}[]};
 const duration=Number(raw.format?.duration),stream=raw.streams?.[0];
 if(!raw.format?.format_name?.split(",").includes("mp4")||!Number.isFinite(duration)||duration<=0||duration>200||
  !stream||!Number.isInteger(Number(stream.width))||Number(stream.width)<32||
  !Number.isInteger(Number(stream.height))||Number(stream.height)<32)throw new Error("pdv_sale_clip_probe_invalid");
 return {durationSeconds:duration};
}
export async function createPdvSalePreview(filePath:string,signedUrl:string){
 const ffmpeg=await resolveFfmpeg();
 const previewPath=path.join(path.dirname(filePath),path.basename(filePath)+".preview.jpg");
 try{
 const output=await exec(ffmpeg,["-nostdin","-v","error","-ss","0.5","-i",filePath,
   "-frames:v","1","-vf","scale=640:-2:force_original_aspect_ratio=decrease:out_range=full,format=yuvj420p",
   "-c:v","mjpeg","-color_range","pc","-q:v","6","-y",previewPath],{timeout:20000,maxBuffer:65536,windowsHide:true});
 void output;
 const info=await stat(previewPath);
 if(!info.isFile()||info.size<1024||info.size>524288)throw new Error("pdv_sale_preview_invalid");
 const bytes=await readFile(previewPath);
 const sha256=createHash("sha256").update(bytes).digest("hex");
 const target=new URL(signedUrl);
 if(target.protocol!=="https:")throw new Error("pdv_sale_preview_target_invalid");
 const form=new FormData();
 form.append("file",new Blob([new Uint8Array(bytes)],{type:"image/jpeg"}),"preview.jpg");
 form.append("cacheControl","3600");
 const signal=AbortSignal.timeout(30000);
 const response=await fetch(target,{method:"PUT",headers:{"x-upsert":"true"},body:form,signal,redirect:"error"});
 if(!response.ok)throw new Error("pdv_sale_preview_upload_failed");
 return {byteSize:bytes.length,sha256};
 }finally{await rm(previewPath,{force:true}).catch(()=>undefined);}
}
export type PdvSaleClipWorkerDependencies=Readonly<{
 request:<T>(apiBaseUrl:string,agentToken:string,path:string,init?:RequestInit,timeoutMs?:number)=>Promise<T>;
 source:(cameraId:string)=>{buildIntegrationClip:(request:{
  requestId:string;eventId:string;clipStartsAt:string;clipEndsAt:string;durationSeconds:number;timeBudgetMs?:number;
 })=>Promise<{path:string}>}|null;
 upload:(signedUrl:string,filePath:string)=>Promise<{byteSize:number;contentSha256:string}>;
 probe:(filePath:string)=>Promise<{durationSeconds:number}>;
 preview:(filePath:string,signedUrl:string)=>Promise<{byteSize:number;sha256:string}>;
 submitTemporal:typeof uploadPdvSequence;
 cache?:FiscalClipCache;
}>;
const defaultDeps:PdvSaleClipWorkerDependencies={
 request:requestAgentJsonV102,source:activeTimeline,upload:uploadClipToSignedUrl,probe:probePdvSaleVideo,
 preview:createPdvSalePreview,submitTemporal:uploadPdvSequence,cache:fiscalClipCache,
};
/**
 * Only one Agent worker processes a fiscal clip at once. No backfill by the
 * movement detector, no duplicate decoder. Every retry keeps the server's
 * sale/terminal/zone identity; the Agent never invents a sale.
 */
export async function pollAndProcessPdvSaleClip(input:Readonly<{
 enabled:boolean;apiBaseUrl:string;agentToken:string;
 authorizedCamera:(cameraId:string)=>boolean;
 captureGrant:(request:PdvSaleClipRequest)=>Readonly<{
  authenticatedAssignment:unknown;expected:IntegrationCaptureScope;
 }>|null;
}>,deps:PdvSaleClipWorkerDependencies=defaultDeps){
 if(!input.enabled)return {status:"off" as const};
 const payload=await deps.request<{ok:boolean;request?:unknown}>(input.apiBaseUrl,input.agentToken,
  "/api/agent/pdv/sale-clips/pending",{method:"GET",headers:{"x-monitoria-mp4-sampling":"1",...(process.platform==="win32"?{"x-monitoria-pdv-local-receipts":"1"}:{})}},15000);
 if(payload?.ok!==true)return {status:"unavailable" as const};
 if(!payload.request)return {status:"idle" as const};
 if(!validPdvSaleClipRequest(payload.request))return {status:"invalid" as const};
 const job=payload.request;
 let filePath:string|null=null,uploaded=false,cacheRelease:(()=>void)|undefined;
 const report=async(status:"ready"|"failed",details:{
  byteSize:number;contentSha256:string|null;previewByteSize:number;previewSha256:string|null;
  actualDurationSeconds:number|null;visualSubmitted:boolean;errorCode:string|null;
 })=>deps.request<{ok:boolean;status?:string;duplicate?:boolean}>(input.apiBaseUrl,input.agentToken,
   "/api/agent/pdv/sale-clips/"+job.requestId+"/complete",{
   method:"POST",headers:{"Content-Type":"application/json"},
   body:JSON.stringify({claimToken:job.claimToken,status,...details}),
  },30000);
 try{
  if(!input.authorizedCamera(job.cameraId))throw new Error("pdv_sale_camera_revoked");
  const cached=await deps.cache?.load(job).catch(()=>null);
  cacheRelease=cached?.release;
  const timeline=deps.source(job.cameraId);
  if(!cached&&!timeline)throw new Error("pdv_sale_timeline_missing");
  const built=cached??await timeline!.buildIntegrationClip({
   requestId:job.requestId,eventId:job.requestId,clipStartsAt:job.clipStartsAt,
   clipEndsAt:job.clipEndsAt,durationSeconds:job.durationSeconds,timeBudgetMs:120000,
  });
  filePath=built.path;
  const probe=await deps.probe(built.path);
  const tolerance=Math.max(2,Math.min(5,job.durationSeconds*.06));
  if(probe.durationSeconds+tolerance<job.durationSeconds||
     probe.durationSeconds/job.durationSeconds<.94)throw new Error("pdv_sale_video_incomplete");
  if(!input.authorizedCamera(job.cameraId))throw new Error("pdv_sale_camera_revoked");
  // Keep the exact verified local MP4 until the server positively confirms
  // ready. The cache is bounded, and unavailable disk must not block upload.
  if(!cached)await deps.cache?.store(job,built.path).catch(()=>undefined);
  if(!input.authorizedCamera(job.cameraId))throw new Error("pdv_sale_camera_revoked");
  const [info,preview]=await Promise.all([
    deps.upload(job.signedUrl,built.path),
    deps.preview(built.path,job.previewSignedUrl),
  ]);
  if(info.byteSize<10000||info.byteSize>100*1024*1024||!/^[a-f0-9]{64}$/.test(info.contentSha256))throw new Error("pdv_sale_upload_invalid");
  uploaded=true;
  // The visual sequence has the SAME immutable request UUID as the clip part;
  // no fuzzy matching is necessary to find IA interpretation for this receipt.
  // A vision outage must never hide a valid paid sale or its real video.
  const delegated=job.localReceipt?job.sampleFromMp4==="server":job.sampleFromMp4==="worker";
  const grant=delegated||job.localReceipt?null:input.captureGrant(job);
  const visual=delegated?null:job.localReceipt&&job.organizationId?await deps.submitTemporal({
    enabled:true,authenticatedAssignment:null,expected:{organizationId:job.organizationId,cameraId:job.cameraId,branchId:job.branchCode,terminalId:job.terminalId,zoneId:job.zoneId},
    localClaim:{...job.localReceipt,claimToken:job.claimToken},sessionId:job.requestId,startedAt:job.clipStartsAt,endedAt:job.clipEndsAt,filePath:built.path,apiBaseUrl:input.apiBaseUrl,agentToken:input.agentToken,
  }).catch(()=>({status:"unavailable" as const})):grant?await deps.submitTemporal({
    enabled:true,authenticatedAssignment:grant.authenticatedAssignment,
    expected:grant.expected,sessionId:job.requestId,
    startedAt:job.clipStartsAt,endedAt:job.clipEndsAt,
    filePath:built.path,apiBaseUrl:input.apiBaseUrl,agentToken:input.agentToken,
  }).catch(()=>({status:"unavailable" as const})):null;
  const visualSubmitted=visual?.status==="submitted";
  const completionDetails={
   byteSize:info.byteSize,contentSha256:info.contentSha256,
   previewByteSize:preview.byteSize,previewSha256:preview.sha256,
   actualDurationSeconds:probe.durationSeconds,visualSubmitted,errorCode:null,
  };
  // Retry only the idempotent confirmation, not upload, FFmpeg or AI.
  for(let attempt=0;attempt<2;attempt++){
   const completion=await report("ready",completionDetails).catch(()=>null);
   if(completion?.ok===true&&(completion.status==="ready"||completion.duplicate===true)){
    cacheRelease?.();cacheRelease=undefined;
    await deps.cache?.remove(job).catch(()=>undefined);
    return {status:"ready" as const};
   }
   if(completion!==null)break;
  }
  return {status:"unconfirmed" as const};
 }catch(error){
  // Once media was uploaded, never downgrade an ambiguous ready confirmation
  // into a capture failure; the server may have already committed the result.
  if(uploaded)return {status:"unconfirmed" as const};
  const code=error instanceof Error?error.message:"";
  const kind=/^pdv_sale_[a-z_]+$/.test(code)?code:
   code==="pdv_capture_no_segments"?"pdv_sale_source_missing":
   code==="pdv_capture_deadline"?"pdv_sale_capture_deadline":"pdv_sale_capture_failed";
  await report("failed",{
   byteSize:0,contentSha256:null,previewByteSize:0,previewSha256:null,
   actualDurationSeconds:null,visualSubmitted:false,errorCode:kind,
  }).catch(()=>undefined);
  return {status:uploaded?"unconfirmed" as const:"failed" as const};
 }finally{
  cacheRelease?.();
  // The shared timeline creates an Agent-owned UUID/clip.mp4 work directory.
  // Never recursively delete another path supplied from an API payload.
  if(filePath&&path.basename(filePath)==="clip.mp4"&&
   path.basename(path.dirname(filePath))===job.requestId)
   await rm(path.dirname(filePath),{recursive:true,force:true}).catch(()=>undefined);
 }
}

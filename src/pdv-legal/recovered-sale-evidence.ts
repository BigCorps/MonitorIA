import type {SupabaseClient} from "@supabase/supabase-js";
import {createHash} from "node:crypto";
import sharp from "sharp";
import {readObject,type UploadedClipRow} from "./uploaded-clip-recovery";
import {inspectPdvUploadedVideo} from "./uploaded-video-integrity";
import {extractRecoveredVideoFrames} from "./recovered-video-frames";
import {loadAdaptiveVideoBounds} from "./adaptive-video-profile";
import {loadFrozenFiscalSamplingPlan} from "./frozen-fiscal-sampling-plan";
import {pdvTemporalSequenceSchema,type PdvTemporalSequence} from "./temporal-sequence";
import {authorizeTemporalIngestion,parseTemporalSubmission,admitTemporalSubmission,storeTemporalSubmission} from "./temporal-ingestion";
import {makeTemporalStorage} from "./temporal-storage";
import {ONII_SHARED_CONTEXT_CODE} from "@/src/pdv/onii-archive-plan";
import {authorizeLocalPdvClip} from "@/src/pdv/local-receipt-clip-queue";

export type ReadyRecoveryRow=UploadedClipRow&{
 content_sha256:string;byte_size:number;preview_sha256:string|null;visual_submitted:boolean;next_attempt_at:string;
 local_module_id?:string|null;sale_id?:string;error_code?:string|null;
};
export const recoveredEvidenceSelect="id,organization_id,agent_id,camera_id,zone_id,branch_code,terminal_id,status,attempts,updated_at,lease_expires_at,requested_start_at,requested_end_at,expires_at,content_sha256,byte_size,preview_sha256,visual_submitted,next_attempt_at";
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const stableId=(id:string,hash:string,offset:number)=>{
 const s=createHash("sha256").update(id+":"+hash+":"+offset).digest("hex");
 return s.slice(0,8)+"-"+s.slice(8,12)+"-5"+s.slice(13,16)+"-8"+s.slice(17,20)+"-"+s.slice(20,32);
};
const exact=(s:PdvTemporalSequence,row:ReadyRecoveryRow)=>s.organizationId===row.organization_id&&s.cameraId===row.camera_id&&s.sessionId===row.id&&s.zoneId===row.zone_id&&s.branchId===row.branch_code&&s.terminalId.toUpperCase()===row.terminal_id.toUpperCase()&&(row.local_module_id?s.localReceipt?.moduleId===row.local_module_id&&s.localReceipt?.saleId===row.sale_id:!s.localReceipt)&&Date.parse(s.startedAt)===Date.parse(row.requested_start_at)&&Date.parse(s.endedAt)===Date.parse(row.requested_end_at);
export function recoveredSequence(row:Pick<ReadyRecoveryRow,"id"|"organization_id"|"camera_id"|"zone_id"|"branch_code"|"terminal_id"|"local_module_id"|"sale_id"|"requested_start_at"|"requested_end_at">,frames:readonly {offsetMs:number;bytes:Buffer}[],provider:"syndata"|"onii"="syndata"){
 const duration=Date.parse(row.requested_end_at)-Date.parse(row.requested_start_at);
 let previous=0,gap=1;
 const list=frames.map((f,i)=>{
  if(!Number.isInteger(f.offsetMs)||f.offsetMs<=previous||f.offsetMs>duration)throw Error("pdv_recovered_frame_order");
  gap=Math.max(gap,f.offsetMs-previous);previous=f.offsetMs;
  return {evidenceId:stableId(row.id,sha(f.bytes),f.offsetMs),sequence:i,offsetMs:f.offsetMs};
 });
 gap=Math.max(gap,duration-previous);
 return pdvTemporalSequenceSchema.parse({version:row.local_module_id?2:1,...(row.local_module_id?{localReceipt:{provider,moduleId:row.local_module_id,saleId:row.sale_id}}:{}),organizationId:row.organization_id,cameraId:row.camera_id,sessionId:row.id,zoneId:row.zone_id,branchId:row.branch_code,terminalId:row.terminal_id.toUpperCase(),startedAt:new Date(row.requested_start_at).toISOString(),endedAt:new Date(row.requested_end_at).toISOString(),clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:false,maximumGapMs:gap},frames:list});
}

/** Recover only a receipt already marked ready with a verified MP4. A
 * short durable backoff on that row prevents overlapping cron invocations.
 * Never create another AI session for a sale with an existing session. */
export async function completeRecoveredPdvEvidence(db:SupabaseClient,row:ReadyRecoveryRow,options?:{previewOnly?:boolean;localProvider?:"syndata"|"onii"}){
 const previewOnly=options?.previewOnly===true;
 if(previewOnly&&(row.preview_sha256||row.local_module_id))return false;
 const provider=options?.localProvider??"syndata";
 const now=Date.now();
 if(row.error_code===ONII_SHARED_CONTEXT_CODE||row.status!=="ready"||![row.id,row.organization_id,row.camera_id,row.agent_id,row.zone_id].every(x=>uuid.test(x))||!/^[a-f0-9]{64}$/.test(row.content_sha256??"")||Date.parse(row.expires_at)<=now||Date.parse(row.next_attempt_at)>now||row.preview_sha256&&row.visual_submitted)return false;
 const duration=Date.parse(row.requested_end_at)-Date.parse(row.requested_start_at);
 if(!Number.isFinite(duration)||duration<1000||duration>180000)return false;
 if(row.local_module_id&&(!row.sale_id||!await authorizeLocalPdvClip(db,row.organization_id,{...row,local_module_id:row.local_module_id,sale_id:row.sale_id})))return false;
 // Never move a ready video backwards into the device's claim queue.
 const lockUntil=new Date(now+180000).toISOString();
 const claimed=await db.from("pdv_sale_clips").update({next_attempt_at:lockUntil})
  .eq("organization_id",row.organization_id).eq("id",row.id).eq("agent_id",row.agent_id)
  .eq("status","ready").eq("content_sha256",row.content_sha256).eq("next_attempt_at",row.next_attempt_at)
  .lte("next_attempt_at",new Date(now).toISOString()).gt("expires_at",new Date(now).toISOString()).select("id").maybeSingle();
 if(claimed.error||!claimed.data)return false;
 const base=row.organization_id+"/"+row.camera_id+"/"+row.id;
 try{
  // Reuse a session already durably accepted even when the Agent missed ACK.
  const existing=previewOnly?{data:null,error:null}:await db.from("pdv_temporal_sessions").select("sequence,state").eq("organization_id",row.organization_id).eq("camera_id",row.camera_id).eq("session_id",row.id).maybeSingle();
  if(existing.error)return false;
  let submitted=row.visual_submitted;
  if(existing.data){
   const parsed=pdvTemporalSequenceSchema.safeParse(existing.data.sequence);
   if(!parsed.success||!exact(parsed.data,row)||!await authorizeTemporalIngestion(db,parsed.data))return false;
   if(!submitted){
    const saved=await db.from("pdv_sale_clips").update({visual_submitted:true,analysis_state:"pending",analysis_summary:null,analysis_saved_at:null,updated_at:new Date().toISOString()})
     .eq("organization_id",row.organization_id).eq("id",row.id).eq("status","ready").eq("content_sha256",row.content_sha256).eq("next_attempt_at",lockUntil).eq("visual_submitted",false).select("id").maybeSingle();
    if(saved.error||!saved.data)return false;
    submitted=true;
   }
  }
  if(submitted&&row.preview_sha256)return true;
  const data=await readObject(db,"pdv-sale-clips",base+".mp4",100*1024*1024,"video/mp4");
  if(!data||data.length!==Number(row.byte_size))return false;
  const verified=inspectPdvUploadedVideo(data,duration/1000);
  if(!verified||verified.contentSha256!==row.content_sha256)return false;
  const bounds=row.local_module_id&&row.sale_id?await loadAdaptiveVideoBounds(db,{
   organizationId:row.organization_id,cameraId:row.camera_id,sessionId:row.id,zoneId:row.zone_id,branchId:row.branch_code,
   terminalId:row.terminal_id,startedAt:row.requested_start_at,endedAt:row.requested_end_at,
   localReceipt:{provider,moduleId:row.local_module_id,saleId:row.sale_id}
  }):null;
  // Ready MP4 already matched the completion SHA; only then sample the actual
  // video. Existing reservations/sessions are never rewritten.
  const plan=!submitted&&!existing.data&&bounds&&row.local_module_id&&row.sale_id?
   await loadFrozenFiscalSamplingPlan(db,{...row,local_module_id:row.local_module_id,sale_id:row.sale_id},bounds,verified.actualDurationSeconds,lockUntil):null;
  const frames=await extractRecoveredVideoFrames(data,verified.actualDurationSeconds,duration,row.local_module_id?64:24,bounds??undefined,plan?.offsetsMs??[],!!plan);
  const sequence=recoveredSequence(row,frames,provider);
  if(!previewOnly&&!await authorizeTemporalIngestion(db,sequence))return false;
  if(!row.preview_sha256){
   const cover=frames[Math.floor((frames.length-1)/2)]!.bytes;
   const store=db.storage.from("pdv-sale-frames");
   const upload=await store.upload(base+".jpg",cover,{upsert:false,contentType:"image/jpeg",cacheControl:"3600"});
   const jpg=upload.error?await readObject(db,"pdv-sale-frames",base+".jpg",524288,"image/jpeg"):cover;
   if(jpg&&jpg.length>=1024){
    const image=sharp(jpg,{limitInputPixels:4194304,failOn:"warning"}),meta=await image.metadata();
    if(meta.format==="jpeg"&&meta.width&&meta.height){await image.stats();
     const previewSaved=await db.from("pdv_sale_clips").update({preview_byte_size:jpg.length,preview_sha256:sha(jpg),updated_at:new Date().toISOString()})
      .eq("organization_id",row.organization_id).eq("id",row.id).eq("status","ready").eq("content_sha256",row.content_sha256).eq("next_attempt_at",lockUntil).is("preview_sha256",null).select("id").maybeSingle();
     if(previewOnly)return !previewSaved.error&&!!previewSaved.data;
    }
   }
  }
  if(previewOnly)return false;
  if(submitted)return true;
  // No direct call to the AI provider. Reuse the normal reservation, quota,
  // session UUID, authorization/masking and worker. Stable IDs make retries
  // idempotent; an original conflicting reservation is never overwritten.
  const parsed=parseTemporalSubmission({sequence,images:frames.map((frame,i)=>({evidenceId:sequence.frames[i]!.evidenceId,imageBase64:frame.bytes.toString("base64"),byteSize:frame.bytes.length}))},row.organization_id,row.camera_id);
  const storage=makeTemporalStorage(async(name,args)=>{const r=await db.rpc(name,args).abortSignal(AbortSignal.timeout(5000));return {data:r.data,error:r.error};},row.organization_id);
  const admission=await admitTemporalSubmission(parsed,(s,bytes,manifest)=>storage.reserveUpload(s,bytes,manifest),()=>storeTemporalSubmission(db,parsed,(s,manifest)=>storage.registerSequence(s,manifest)));
  if(admission.status!=="registered"){console.warn("pdv_recovered_evidence_admission",admission.status);return false;}
  const saved=await db.from("pdv_sale_clips").update({visual_submitted:true,analysis_state:"pending",analysis_summary:null,analysis_saved_at:null,updated_at:new Date().toISOString()})
   .eq("organization_id",row.organization_id).eq("id",row.id).eq("status","ready").eq("content_sha256",row.content_sha256).eq("next_attempt_at",lockUntil).eq("visual_submitted",false).select("id").maybeSingle();
  return !saved.error&&!!saved.data;
 }catch{console.warn("pdv_recovered_evidence_unavailable");return false;}
}

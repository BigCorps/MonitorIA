import type {SupabaseClient} from "@supabase/supabase-js";
import {createHash} from "node:crypto";
import sharp from "sharp";
import {inspectPdvUploadedVideo} from "./uploaded-video-integrity";
import {PDV_UPLOADED_RECOVERY_WINDOW_MS,recoverableUploadedMp4} from "./sale-clip-recovery";
import type {PdvClipBinding} from "./sale-clip-plan";
import {pdvTemporalSequenceSchema} from "./temporal-sequence";

export const uploadedClipRecoverySelect="id,organization_id,agent_id,camera_id,zone_id,branch_code,terminal_id,status,attempts,updated_at,lease_expires_at,requested_start_at,requested_end_at,expires_at";
export type UploadedClipRow={id:string;organization_id:string;agent_id:string;camera_id:string;zone_id:string;branch_code:string;terminal_id:string;status:string;attempts:number;updated_at:string;lease_expires_at:string|null;requested_start_at:string;requested_end_at:string;expires_at:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const videoBucket="pdv-sale-clips",previewBucket="pdv-sale-frames";

/** Only the scheduled, scoped recovery path uses this metadata prefilter.
 * Keep the former lookup for an absent RPC during rollout/rollback only.
 * An empty result, denied access or a timeout never fans out into INFO calls. */
export async function listPdvUploadedRecoveryCandidates(
 db:SupabaseClient,org:string,bindings:readonly PdvClipBinding[],now:number
){
 if(!bindings.length)return [];
 const rpc="pdv_uploaded_recovery_candidates_v1";
 const result=await db.rpc(rpc,{
  p_organization_id:org,
  p_bindings:bindings.map(b=>({
   agent_id:b.agentId,camera_id:b.cameraId,zone_id:b.zoneId,
   branch_code:b.branchCode,terminal_id:b.terminalId,
  })),
 });
 if(!result.error)return Array.isArray(result.data)?result.data as UploadedClipRow[]:[];
 const missing=result.error.code==="PGRST202"||
   (result.error.code==="42883"&&result.error.message?.includes(rpc));
 if(!missing){
  console.warn("pdv_uploaded_recovery_lookup_failed");
  return [];
 }
 const nowIso=new Date(now).toISOString();
 const prior=await db.from("pdv_sale_clips").select(uploadedClipRecoverySelect)
  .eq("organization_id",org).in("agent_id",[...new Set(bindings.map(b=>b.agentId))])
  .in("camera_id",[...new Set(bindings.map(b=>b.cameraId))])
  .is("local_module_id",null).in("status",["retry","unavailable","claimed"]).gte("attempts",1)
  .gte("requested_start_at",new Date(now-PDV_UPLOADED_RECOVERY_WINDOW_MS).toISOString())
  .gt("expires_at",nowIso)
  .or("status.neq.claimed,lease_expires_at.lte."+nowIso)
  .order("requested_start_at",{ascending:false}).limit(16);
 return prior.error?[]:prior.data??[];
}

/** Read private bytes through a short-lived signed URL. The URL is never
 * returned, logged or accepted from an Agent. Bound reads and reject redirects. */
export async function readObject(db:SupabaseClient,bucket:string,path:string,max:number,expectedMime:string){
 const store=db.storage.from(bucket);
 const info=await store.info(path);
 if(info.error||!info.data)return null;
 const size=Number(info.data.size);
 if(!Number.isSafeInteger(size)||size<=0||size>max||String(info.data.contentType??"").split(";")[0]!==expectedMime)return null;
 const fingerprint=(v:unknown)=>JSON.stringify(v, (key,value)=>["lastAccessedAt","last_accessed_at","lastAccessed","last_accessed"].includes(key)?undefined:value);
 const before=fingerprint(info.data);
 const signed=await store.createSignedUrl(path,60);
 if(signed.error||!signed.data?.signedUrl)return null;
 const url=new URL(signed.data.signedUrl),base=new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"");
 if(url.protocol!=="https:"||url.origin!==base.origin||!url.pathname.startsWith("/storage/v1/object/sign/"+bucket+"/"))return null;
 const response=await fetch(url,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(20_000)});
 if(!response.ok||response.headers.get("content-type")?.split(";")[0]!==expectedMime){await response.body?.cancel();return null;}
 const reader=response.body?.getReader();if(!reader)return null;
 const data=Buffer.alloc(size);let offset=0;
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;if(offset+value.length>size){await reader.cancel();return null;}data.set(value,offset);offset+=value.length;}
 }finally{reader.releaseLock();}
 if(offset!==size)return null;
 // The signed upload URL may have been used by a concurrent worker. Refuse
 // a changed object; the DB compare-and-set below protects claim ownership.
 const after=await store.info(path);
 if(after.error||!after.data||fingerprint(after.data)!==before)return null;
 return data;
}

/** Caller has verified the current exact Agent, camera and terminal binding.
 * A failed preview must not invalidate a structurally verified MP4. Recovery
 * never invents a thumbnail or a visual interpretation, and never resets retries. */
export async function recoverPdvUploadedClip(db:SupabaseClient,row:UploadedClipRow,claimToken?:string){
 if(![row.id,row.organization_id,row.camera_id,row.agent_id,row.zone_id].every(v=>uuid.test(v))||Number(row.attempts)<1||Date.parse(row.expires_at)<=Date.now())return false;
 if(claimToken?row.status!=="claimed":!(["retry","unavailable"].includes(row.status)||row.status==="claimed"&&Date.parse(row.lease_expires_at??"")<=Date.now()))return false;
 try{
  const base=row.organization_id+"/"+row.camera_id+"/"+row.id;
  const info=await db.storage.from(videoBucket).info(base+".mp4");
  if(info.error||!recoverableUploadedMp4(info.data))return false;
  const data=await readObject(db,videoBucket,base+".mp4",100*1024*1024,"video/mp4");
  if(!data)return false;
  const expected=(Date.parse(row.requested_end_at)-Date.parse(row.requested_start_at))/1000;
  const verified=inspectPdvUploadedVideo(data,expected);if(!verified)return false;
  let preview:{preview_byte_size:number;preview_sha256:string}|null=null;
  try{
   const jpg=await readObject(db,previewBucket,base+".jpg",524288,"image/jpeg");
   if(jpg&&jpg.length>=1024){
    const image=sharp(jpg,{failOn:"warning",limitInputPixels:16_777_216});
    const meta=await image.metadata();
    if(meta.format==="jpeg"&&meta.width&&meta.height&&(meta.pages??1)===1){
     await image.stats();
     preview={preview_byte_size:jpg.length,preview_sha256:createHash("sha256").update(jpg).digest("hex")};
    }
   }
  }catch{/* Preview is deliberately optional. */}
  const visual=await db.from("pdv_temporal_sessions").select("sequence").eq("organization_id",row.organization_id).eq("camera_id",row.camera_id).eq("session_id",row.id).maybeSingle();
  if(visual.error)return false;
  const sequence=pdvTemporalSequenceSchema.safeParse(visual.data?.sequence);
  const submitted=sequence.success&&sequence.data.sessionId===row.id&&sequence.data.organizationId===row.organization_id&&sequence.data.cameraId===row.camera_id&&sequence.data.zoneId===row.zone_id&&sequence.data.branchId===row.branch_code&&sequence.data.terminalId===row.terminal_id.toUpperCase();
  const now=new Date().toISOString();
  let update=db.from("pdv_sale_clips").update({
   status:"ready",claim_token:null,lease_expires_at:null,byte_size:verified.byteSize,content_sha256:verified.contentSha256,
   actual_duration_seconds:verified.actualDurationSeconds,...(preview??{preview_byte_size:null,preview_sha256:null}),
   visual_submitted:submitted,analysis_state:submitted?"pending":"inconclusive",
   analysis_summary:submitted?null:"Vídeo recuperado do servidor. A análise automática não foi recebida; confira o vídeo original.",
   analysis_saved_at:submitted?null:now,error_code:null,ready_at:now,updated_at:now,
  }).eq("id",row.id).eq("organization_id",row.organization_id).eq("agent_id",row.agent_id)
   .eq("camera_id",row.camera_id).eq("zone_id",row.zone_id).eq("status",row.status)
   .eq("attempts",row.attempts).eq("updated_at",row.updated_at).gt("expires_at",now);
  if(claimToken)update=update.eq("claim_token",claimToken).gt("lease_expires_at",now);
  else if(row.status==="claimed")update=update.lte("lease_expires_at",now);
  const saved=await update.select("id").maybeSingle();
  return !saved.error&&!!saved.data;
 }catch{return false;}
}

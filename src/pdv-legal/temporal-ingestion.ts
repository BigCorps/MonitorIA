import {createHash} from "node:crypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
import {pdvTemporalSequenceSchema,type PdvTemporalSequence} from "./temporal-sequence";
import {authorizeLocalPdvClip} from "@/src/pdv/local-receipt-clip-queue";
import {isAuthorizedPdvTerminal} from "./authorized-terminals";
export const PDV_TEMPORAL_BUCKET="pdv-temporal-frames";
export const PDV_TEMPORAL_MAX_REQUEST_BYTES=4*1024*1024;
const image=z.object({evidenceId:z.string().uuid(),imageBase64:z.string().min(8).max(350000),byteSize:z.number().int().positive().max(256*1024)}).strict();
const submission=z.object({sequence:pdvTemporalSequenceSchema,images:z.array(image).min(2).max(64)}).strict();
export type TemporalFrameRow=Readonly<{evidenceId:string;sha256:string;storagePath:string;byteSize:number}>;
export function parseTemporalSubmission(raw:unknown,organizationId:string,cameraId:string){
 const p=submission.parse(raw);
 if(p.sequence.organizationId!==organizationId||p.sequence.cameraId!==cameraId)throw new Error("pdv_temporal_scope");
 if(p.images.length!==p.sequence.frames.length||new Set(p.images.map(i=>i.evidenceId)).size!==p.images.length)throw new Error("pdv_temporal_images");
 let total=0;
 const images=p.sequence.frames.map(frame=>{
  const i=p.images.find(x=>x.evidenceId===frame.evidenceId);if(!i)throw new Error("pdv_temporal_images");
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(i.imageBase64))throw new Error("pdv_temporal_images");
  const bytes=Buffer.from(i.imageBase64,"base64");total+=bytes.length;
  if(bytes.toString("base64")!==i.imageBase64||bytes.length!==i.byteSize||bytes.length<4||bytes.length>256*1024||total>2500*1024||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255||bytes[bytes.length-2]!==255||bytes[bytes.length-1]!==217)throw new Error("pdv_temporal_images");
  const sha256=createHash("sha256").update(bytes).digest("hex");
  return {evidenceId:frame.evidenceId,sha256,byteSize:bytes.length,bytes,storagePath:`${organizationId}/${p.sequence.sessionId}/${frame.evidenceId}/${sha256}.jpg`};
 });
 // Agent-reported wall times are not calibrated by uploading a sequence.
 const sequence:PdvTemporalSequence={...p.sequence,terminalId:p.sequence.localReceipt?.provider==="mini_marketing"?p.sequence.terminalId:p.sequence.terminalId.toUpperCase(),clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null}};
 return {sequence,images};
}
/** Authenticated Agent-camera linkage is checked by the caller before this
 * independent integration authorization. Relative vision needs no clock anchor. */
export async function authorizeTemporalIngestion(admin:SupabaseClient,sequence:PdvTemporalSequence,env:Readonly<Record<string,string|undefined>>=process.env):Promise<boolean>{
 if(sequence.version===2){
  if(env.PDV_TEMPORAL_API_ENABLED!=="true"||env.PDV_SALE_CLIPS_ENABLED!=="true"||!sequence.localReceipt)return false;
  try{
   const item=await admin.from("pdv_sale_clips").select("id,local_module_id,agent_id,camera_id,zone_id,branch_code,terminal_id,sale_id,status,requested_start_at,requested_end_at,expires_at")
    .eq("organization_id",sequence.organizationId).eq("id",sequence.sessionId).eq("local_module_id",sequence.localReceipt.moduleId).maybeSingle();
   const c=item.data;
   if(item.error||!c||(sequence.localReceipt.provider==="mini_marketing"?c.status!=="ready":!["claimed","ready"].includes(c.status))||Date.parse(c.expires_at)<=Date.now()||c.camera_id!==sequence.cameraId||c.zone_id!==sequence.zoneId||c.branch_code!==sequence.branchId||c.terminal_id!==sequence.terminalId||c.sale_id!==sequence.localReceipt.saleId||Date.parse(c.requested_start_at)!==Date.parse(sequence.startedAt)||Date.parse(c.requested_end_at)!==Date.parse(sequence.endedAt))return false;
   return authorizeLocalPdvClip(admin,sequence.organizationId,{...c,local_module_id:sequence.localReceipt.moduleId,provider:sequence.localReceipt.provider});
  }catch{return false;}
 }
 if(env.PDV_TEMPORAL_API_ENABLED!=="true"||env.PDV_LEGAL_PILOT_CONFIG_ENABLED!=="true"||env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED!=="true"||env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED!=="true"||env.PDV_LEGAL_PILOT_ORGANIZATION_ID!==sequence.organizationId||!isAuthorizedPdvTerminal(env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,sequence.organizationId,sequence.branchId,sequence.terminalId))return false;
 const signal=AbortSignal.timeout(5000),org=sequence.organizationId;
 try{
  const [connection,binding,rights,zone,camera]=await Promise.all([
   admin.from("pdv_legal_connections").select("id,status").eq("organization_id",org).abortSignal(signal).maybeSingle(),
   admin.from("pdv_legal_camera_bindings").select("camera_id,zone_id,branch_code,terminal_id").eq("organization_id",org).eq("branch_code",sequence.branchId).eq("terminal_id",sequence.terminalId).eq("status","draft").limit(2).abortSignal(signal),
   admin.from("camera_entitlements").select("monitoring_allowed,plan_code,clip_enabled,capture_ends_at").eq("organization_id",org).eq("camera_id",sequence.cameraId).abortSignal(signal).maybeSingle(),
   admin.from("camera_zones").select("camera_profile_id").eq("organization_id",org).eq("id",sequence.zoneId).abortSignal(signal).maybeSingle(),
   admin.from("cameras").select("pairing_status").eq("organization_id",org).eq("id",sequence.cameraId).abortSignal(signal).maybeSingle(),
  ]);
  if([connection,binding,rights,zone,camera].some(r=>r.error)||connection.data?.status!=="paused"||binding.data?.length!==1||binding.data[0]?.camera_id!==sequence.cameraId||binding.data[0]?.zone_id!==sequence.zoneId||rights.data?.monitoring_allowed!==true||rights.data?.plan_code!=="intensive"||rights.data?.clip_enabled!==true||camera.data?.pairing_status!=="paired"||!zone.data)return false;
  if(rights.data.capture_ends_at&&!(Date.parse(rights.data.capture_ends_at)>Date.now()))return false;
  const profile=await admin.from("camera_profiles").select("id").eq("organization_id",org).eq("camera_id",sequence.cameraId).eq("id",zone.data.camera_profile_id).eq("is_active",true).abortSignal(signal).maybeSingle();
  return !profile.error&&!!profile.data;
 }catch{return false;}
}
export async function storeTemporalSubmission(admin:SupabaseClient,parsed:ReturnType<typeof parseTemporalSubmission>,register:(sequence:PdvTemporalSequence,frames:readonly TemporalFrameRow[])=>Promise<boolean>):Promise<boolean>{
 const rows:TemporalFrameRow[]=[];
 for(const i of parsed.images){
  const result=await admin.storage.from(PDV_TEMPORAL_BUCKET).upload(i.storagePath,i.bytes,{upsert:false,contentType:"image/jpeg",cacheControl:"0"});
  if(result.error){
   // A retry may refer to immutable bytes already uploaded. Verify instead of overwriting.
   const found=await admin.storage.from(PDV_TEMPORAL_BUCKET).download(i.storagePath);
   if(found.error||!found.data||found.data.size!==i.byteSize)throw new Error("pdv_temporal_storage_unavailable");
   const bytes=Buffer.from(await found.data.arrayBuffer());
   if(createHash("sha256").update(bytes).digest("hex")!==i.sha256)throw new Error("pdv_temporal_storage_conflict");
  }
  rows.push({evidenceId:i.evidenceId,sha256:i.sha256,storagePath:i.storagePath,byteSize:i.byteSize});
 }
 return register(parsed.sequence,rows);
}

/** Admission is durable and precedes even the first storage write. Failed/partial
 * attempts retain quota, preventing unlimited orphan uploads by retries. */
export async function admitTemporalSubmission(parsed:ReturnType<typeof parseTemporalSubmission>,reserve:(sequence:PdvTemporalSequence,totalBytes:number,frames:readonly TemporalFrameRow[])=>Promise<boolean>,store:()=>Promise<boolean>):Promise<{status:"limited"|"registered"|"conflict"}>{
 const totalBytes=parsed.images.reduce((n,image)=>n+image.byteSize,0);
 const frames=parsed.images.map(({evidenceId,sha256,storagePath,byteSize})=>({evidenceId,sha256,storagePath,byteSize}));
 if(!await reserve(parsed.sequence,totalBytes,frames))return {status:"limited"};
 return {status:await store()?"registered":"conflict"};
}

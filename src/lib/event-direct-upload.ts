import { Buffer } from "node:buffer";
import { z } from "zod";
import type { AuthenticatedAgentCamera } from "./agent-camera";
import { DirectEventSubmissionSchema, MAX_FRAME_BYTES, type DirectFrameManifest } from "./event-ingestion-frame-contract";
import { directFrameStagingPath, verifyDirectFrameBytes, type DirectGrantScope } from "./event-direct-frame-verification";

export const DIRECT_STAGING_BUCKET = "event-keyframe-staging";
const UUID = z.string().uuid();
const PILOT_SCOPE = z.object({ organizationId: UUID, cameraId: UUID, agentId: UUID, expiresAt: z.string().datetime({offset:true}) }).strict();
export const DirectConfirmSchema = z.object({ directGrantId: UUID, eventId: UUID }).strict();
const grantSchema=z.object({
 id:UUID, organization_id:UUID,camera_id:UUID,agent_id:UUID,event_id:UUID,admission_job_id:UUID,
 manifest:DirectEventSubmissionSchema, confirm_until:z.string(), cleanup_after:z.string(),
 confirm_started_at:z.string().nullable(),aborted_at:z.string().nullable(),acknowledged_at:z.string().nullable(),
}).passthrough();
type Grant = z.infer<typeof grantSchema>;
type Manifest = z.infer<typeof DirectEventSubmissionSchema>;
type DB = AuthenticatedAgentCamera["supabase"];

export class DirectUploadError extends Error {
 constructor(public readonly code:string,public readonly status:400|403|409|413|503=409){ super(code); }
}
const fallback=()=>new DirectUploadError("direct_upload_fallback",409);

export function directPilotScope(authenticated: Pick<AuthenticatedAgentCamera,"camera"|"agent">, requireEnabled=true, now=Date.now(), env:Record<string,string|undefined>=process.env) {
 let config:z.infer<typeof PILOT_SCOPE>;
 try{
  const json=env.MONITORIA_EVENT_DIRECT_PILOT_SCOPE??"";
  if(json.length>2048)return null;
  config=PILOT_SCOPE.parse(JSON.parse(json));
 }catch{return null;}
 if(authenticated.agent.platform!=="linux"||authenticated.agent.androidMode||
    config.agentId!==authenticated.agent.id||config.cameraId!==authenticated.camera.id||
    config.organizationId!==authenticated.camera.organizationId||config.organizationId!==authenticated.agent.organizationId)return null;
 const expiry=Date.parse(config.expiresAt);
 if(requireEnabled&&(env.MONITORIA_EVENT_DIRECT_PILOT_ENABLED!=="1"||expiry<=now||expiry>now+48*3600000))return null;
 return config;
}
type DirectAdmissionScope = {organizationId:string;cameraId:string;agentId:string;mode:"pilot"|"production"};
export function directUploadEnabled(env:Record<string,string|undefined>=process.env){
 return env.MONITORIA_EVENT_DIRECT_PILOT_ENABLED==="1"||env.MONITORIA_EVENT_DIRECT_PRODUCTION_ENABLED==="1";
}
/** Production is never inferred from a client-supplied scope. The production
 * reserve/claim RPCs check a durable service-role-only opt-in transactionally. */
export function directAdmissionScope(auth:Pick<AuthenticatedAgentCamera,"camera"|"agent">, now=Date.now(), env:Record<string,string|undefined>=process.env):DirectAdmissionScope|null{
 const pilot=directPilotScope(auth,true,now,env);
 if(pilot)return {organizationId:pilot.organizationId,cameraId:pilot.cameraId,agentId:pilot.agentId,mode:"pilot"};
 const windows=env.MONITORIA_EVENT_DIRECT_WINDOWS_ENABLED==="1"&&
   auth.agent.platform==="win32"&&auth.agent.installationProved===true&&auth.agent.version==="1.1.0";
 if(env.MONITORIA_EVENT_DIRECT_PRODUCTION_ENABLED!=="1"||(!windows&&auth.agent.platform!=="linux")||auth.agent.androidMode||
    auth.agent.organizationId!==auth.camera.organizationId)return null;
 const {organizationId,id:cameraId}=auth.camera,agentId=auth.agent.id;
 if(![organizationId,cameraId,agentId].every(v=>UUID.safeParse(v).success))return null;
 return {organizationId,cameraId,agentId,mode:"production"};
}
const liveScopeRpc=(scope:DirectAdmissionScope)=>scope.mode==="production"?"event_direct_upload_production_scope_v1":"event_direct_upload_scope_v1";
const sameAdmissionScope=(scope:DirectAdmissionScope,auth:AuthenticatedAgentCamera)=>{
 const current=directAdmissionScope(auth);
 return !!current&&current.mode===scope.mode&&current.organizationId===scope.organizationId&&current.cameraId===scope.cameraId&&current.agentId===scope.agentId;
};
const grantScope=(g:Grant):DirectGrantScope=>({organizationId:g.organization_id,cameraId:g.camera_id,agentId:g.agent_id,eventId:g.event_id,grantId:g.id});
const grantArgs=(g:Grant)=>({p_id:g.id,p_org:g.organization_id,p_camera:g.camera_id,p_agent:g.agent_id});

export async function readBoundedDirectJson(request:Request):Promise<unknown>{
 const limit=65536;
 const declared=request.headers.get("content-length");
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>limit))throw new DirectUploadError("direct_manifest_too_large",413);
 if(!request.body)throw new DirectUploadError("invalid_json",400);
 const reader=request.body.getReader();
 const chunks:Uint8Array[]=[];let size=0;
 try{
  for(;;){
   const {done,value}=await reader.read(); if(done)break;
   size+=value.length;
   if(size>limit){await reader.cancel();throw new DirectUploadError("direct_manifest_too_large",413);}
   chunks.push(value);
  }
 }finally{reader.releaseLock();}
 try{return JSON.parse(Buffer.concat(chunks).toString("utf8"));}
 catch{throw new DirectUploadError("invalid_json",400);}
}

export function checkedDirectStorageUrl(raw:string, kind:"upload"|"read", path:string, origin=process.env.NEXT_PUBLIC_SUPABASE_URL??""){
 let target:URL,base:URL;
 try{target=new URL(raw);base=new URL(origin);}catch{throw fallback();}
 const prefix=kind==="upload"?"object/upload/sign":"object/sign";
 if(base.protocol!=="https:"||target.protocol!=="https:"||target.origin!==base.origin||
    target.username||target.password||target.hash||
    target.pathname!=="/storage/v1/"+prefix+"/"+DIRECT_STAGING_BUCKET+"/"+path||
    !target.searchParams.get("token"))throw fallback();
 return target;
}

/** Read at most the exact declared bytes (bucket also caps physical uploads).
 * Do not accept redirects, external URLs, misleading lengths or mismatched hashes. */
export async function readVerifiedDirectFrame(response:Response,frame:DirectFrameManifest){
 const length=response.headers.get("content-length"),type=response.headers.get("content-type")??"";
 if(!response.ok||!response.body||type.split(";")[0]?.trim().toLowerCase()!=="image/jpeg"||
    (length!==null&&(!/^\d+$/.test(length)||Number(length)!==frame.byteSize))){
  await response.body?.cancel().catch(()=>{});throw fallback();
 }
 const reader=response.body.getReader(),bytes=Buffer.alloc(frame.byteSize);let count=0;
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;
   if(count+value.length>frame.byteSize||count+value.length>MAX_FRAME_BYTES){await reader.cancel();throw fallback();}
   bytes.set(value,count);count+=value.length;
  }
 }finally{reader.releaseLock();}
 if(count!==frame.byteSize)throw fallback();
 try{verifyDirectFrameBytes(frame,bytes,type);}catch{throw fallback();}
}

export async function prepareDirectEvent(auth:AuthenticatedAgentCamera, manifest:Manifest) {
 const scope=directAdmissionScope(auth); if(!scope)throw fallback();
 const db=auth.supabase;
 // The grant RPC rechecks live link/entitlement and capture session under authoritative database scope.
 const result=await db.rpc(scope.mode==="production"?"reserve_event_direct_production_grant_v1":"reserve_event_direct_grant_v1",{p_org:scope.organizationId,p_camera:scope.cameraId,p_agent:scope.agentId,p_event:manifest.eventId,p_manifest:manifest}).abortSignal(AbortSignal.timeout(5000));
 const grant=z.object({id:UUID,confirm_until:z.string(),admission_job_id:UUID}).safeParse(result.data);
 if(result.error||!grant.success)throw fallback();
 const bound:DirectGrantScope={organizationId:scope.organizationId,cameraId:scope.cameraId,agentId:scope.agentId,eventId:manifest.eventId,grantId:grant.data.id};
 const started=Date.now();
 const uploads=await Promise.all(manifest.frames.map(async frame=>{
  const path=directFrameStagingPath(bound,frame);
  const {data,error}=await db.storage.from(DIRECT_STAGING_BUCKET).createSignedUploadUrl(path,{upsert:false});
  if(error||!data||data.path!==path||Date.now()-started>30000||Date.parse(grant.data.confirm_until)<=Date.now())throw fallback();
  const url=checkedDirectStorageUrl(data.signedUrl,"upload",path);
  return {label:frame.label,url:url.toString()};
 }));
 if(scope.mode==="production"){
  const check=await db.rpc(liveScopeRpc(scope),{p_org:scope.organizationId,p_camera:scope.cameraId,p_agent:scope.agentId}).abortSignal(AbortSignal.timeout(5000));
  if(check.error||check.data!==true||!sameAdmissionScope(scope,auth)||Date.parse(grant.data.confirm_until)<=Date.now())throw fallback();
 }
 return {directGrantId:grant.data.id,confirmUntil:grant.data.confirm_until,uploads};
}

export async function claimVerifiedDirectEvent(auth:AuthenticatedAgentCamera,confirm:z.infer<typeof DirectConfirmSchema>){
 const scope=directAdmissionScope(auth);if(!scope)throw fallback();
 const db=auth.supabase;
 const r=await db.rpc(scope.mode==="production"?"claim_event_direct_production_grant_v1":"claim_event_direct_grant_v1",{p_id:confirm.directGrantId,p_org:scope.organizationId,p_camera:scope.cameraId,p_agent:scope.agentId}).abortSignal(AbortSignal.timeout(5000));
 const parsed=grantSchema.safeParse(r.data);
 if(r.error||!parsed.success)throw fallback();
 const g=parsed.data;
 if(g.id!==confirm.directGrantId||g.event_id!==confirm.eventId||g.manifest.eventId!==confirm.eventId||
    g.organization_id!==scope.organizationId||g.camera_id!==scope.cameraId||g.agent_id!==scope.agentId||
    !g.confirm_started_at||g.aborted_at||g.acknowledged_at||!(Date.parse(g.confirm_until)>Date.now()))throw fallback();
 // Immutable paths: staging bucket is privileged-only, signed upload is non-upsert and no other
 // untrusted write path is granted. A disposable Storage test must prove this before activation.
 await Promise.all(g.manifest.frames.map(async frame=>{
  const path=directFrameStagingPath(grantScope(g),frame);
  const signed=await db.storage.from(DIRECT_STAGING_BUCKET).createSignedUrl(path,60);
  if(signed.error||!signed.data)throw fallback();
  const url=checkedDirectStorageUrl(signed.data.signedUrl,"read",path);
  const response=await fetch(url,{signal:AbortSignal.timeout(12000),redirect:"error",cache:"no-store"});
  await readVerifiedDirectFrame(response,frame);
 }));
 const live=await db.rpc(liveScopeRpc(scope),{p_org:g.organization_id,p_camera:g.camera_id,p_agent:g.agent_id}).abortSignal(AbortSignal.timeout(5000));
 if(live.error||live.data!==true||!sameAdmissionScope(scope,auth)||!(Date.parse(g.confirm_until)>Date.now()))throw fallback();
 return g;
}

export function directCanonicalPath(g:Grant,frame:DirectFrameManifest){
 const d=new Date(g.manifest.startedAt);
 return [g.organization_id,g.camera_id,String(d.getUTCFullYear()),String(d.getUTCMonth()+1).padStart(2,"0"),
  String(d.getUTCDate()).padStart(2,"0"),g.admission_job_id,frame.label+".jpg"].join("/");
}
export async function copyDirectEventFrame(db:DB,g:Grant,label:string,target:string,sha256:string){
 const frame=g.manifest.frames.find(f=>f.label===label&&f.sha256===sha256);
 if(!frame||target!==directCanonicalPath(g,frame))throw fallback();
 const source=directFrameStagingPath(grantScope(g),frame);
 const result=await db.storage.from(DIRECT_STAGING_BUCKET).copy(source,target,{destinationBucket:"event-keyframes"});
 if(result.error||!result.data)throw fallback();
}

async function purgeAbortedCanonical(db:DB,g:Grant){
 const result=await db.storage.from("event-keyframes").remove(g.manifest.frames.map(f=>directCanonicalPath(g,f)));
 return !result.error;
}
export async function abortDirectEvent(db:DB,g:Grant,staleOnly=false){
 const r=await db.rpc("abort_event_direct_grant_v1",{...grantArgs(g),p_stale_only:staleOnly}).abortSignal(AbortSignal.timeout(5000));
 if(r.error||r.data!=="aborted")return false;
 // SQL transaction already detached the old reserved job. Paths include its unique
 // UUID; new legacy admission uses a new UUID. Cleanup retries via retained grant.
 await purgeAbortedCanonical(db,g).catch(()=>false);
 return true;
}
export async function acknowledgeDirectEvent(db:DB,g:Grant){
 // Best effort, not the authoritative ACK. Durable receipt already exists.
 await db.from("event_direct_upload_grants").update({acknowledged_at:new Date().toISOString()})
  .eq("id",g.id).eq("organization_id",g.organization_id).eq("camera_id",g.camera_id).eq("agent_id",g.agent_id)
  .is("aborted_at",null).abortSignal(AbortSignal.timeout(5000));
}

/** Called only on an existing queued job and the exact preconfigured pilot scope.
 * A legacy retry can reclaim a crashed direct writer after the maximum invocation lifetime. */
export async function recoverStaleDirectJob(auth:AuthenticatedAgentCamera,eventId:string,jobId:string){
 // Scope revocation must not prevent a previously authorized writer's
 // exact, stale reserved job from falling back. The abort RPC locks and
 // refuses any other or already durable job.
 const pilot=directPilotScope(auth,false);
 const recoveryPlatform=auth.agent.platform==="linux"||(auth.agent.platform==="win32"&&auth.agent.installationProved===true);
 const scope=pilot??(recoveryPlatform&&!auth.agent.androidMode&&auth.agent.organizationId===auth.camera.organizationId
  ?{organizationId:auth.camera.organizationId,cameraId:auth.camera.id,agentId:auth.agent.id}:null);
 if(!scope)return false;
 const r=await auth.supabase.from("event_direct_upload_grants").select("*")
 .eq("organization_id",scope.organizationId).eq("camera_id",scope.cameraId).eq("agent_id",scope.agentId)
 .eq("event_id",eventId).eq("admission_job_id",jobId).maybeSingle();
 const parsed=grantSchema.safeParse(r.data);
 return !r.error&&parsed.success&&await abortDirectEvent(auth.supabase,parsed.data,true);
}
export async function cleanupExpiredDirectGrants(db:DB){
 const r=await db.from("event_direct_upload_grants").select("*").lte("cleanup_after",new Date().toISOString())
 .order("cleanup_after",{ascending:true}).limit(64).abortSignal(AbortSignal.timeout(5000));
 if(r.error){
  // Migration absent while default-off on older deployments; no stage ever existed.
  return {status:r.error.code==="42P01"||r.error.code==="PGRST205"?"not_installed":"unavailable",deleted:0};
 }
 let failed=0;
 const candidates:Grant[]=[];
 const deadline=Date.now()+10000;
 for(const row of r.data??[]){
  const parsed=grantSchema.safeParse(row);if(!parsed.success){failed++;continue;}
  const g=parsed.data;
  if(g.confirm_started_at&&!g.aborted_at&&!g.acknowledged_at){
   if(Date.now()>deadline){failed++;continue;}
   // Abort stale receiving job; if durable or missing, do NOT remove canonical objects.
   const outcome=await db.rpc("abort_event_direct_grant_v1",{...grantArgs(g),p_stale_only:true}).abortSignal(AbortSignal.timeout(5000));
   if(outcome.error||!["aborted","durable","no_job"].includes(outcome.data)){failed++;continue;}
   if(outcome.data==="aborted")g.aborted_at=new Date().toISOString();
  }
  candidates.push(g);
 }
 // Batch at most 64 grants / 256 objects. Mark no rows deleted unless both
 // physical cleanup operations succeed. A retry is idempotent.
 const canonical=candidates.filter(g=>g.aborted_at).flatMap(g=>g.manifest.frames.map(f=>directCanonicalPath(g,f)));
 if(canonical.length){
  const result=await db.storage.from("event-keyframes").remove(canonical);
  if(result.error)return {status:"unavailable",deleted:0,failed:failed+candidates.length};
 }
 const paths=candidates.flatMap(g=>g.manifest.frames.map(f=>directFrameStagingPath(grantScope(g),f)));
 if(paths.length){
  const result=await db.storage.from(DIRECT_STAGING_BUCKET).remove(paths);
  if(result.error)return {status:"unavailable",deleted:0,failed:failed+candidates.length};
 }
 if(!candidates.length)return {status:failed?"unavailable":"ok",deleted:0,failed};
 const removed=await db.from("event_direct_upload_grants").delete().in("id",candidates.map(g=>g.id)).lte("cleanup_after",new Date().toISOString()).select("id");
 if(removed.error)return {status:"unavailable",deleted:0,failed:failed+candidates.length};
 const deleted=removed.data?.length??0;
 return {status:failed||deleted!==candidates.length?"unavailable":"ok",deleted,failed:failed+candidates.length-deleted};
}

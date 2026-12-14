import {temporalEvidenceTtl} from "./temporal-evidence-ttl";
import {createHash} from "node:crypto";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {authorizeTemporalIngestion,PDV_TEMPORAL_BUCKET} from "./temporal-ingestion";
import {makeTemporalStorage} from "./temporal-storage";
import {pdvTemporalSequenceSchema} from "./temporal-sequence";
import {processPdvTemporalSession,temporalVisualDigest} from "./temporal-session-executor";
import {analyzePdvTemporalSequence} from "../vision/pdv-temporal-provider";
import {resolveTemporalZone,sameTemporalZone,maskTemporalZoneImage} from "./temporal-zone";
import {mapTemporalFramesBounded} from "./temporal-bounded-frames";
import {loadContinuousCountingProfile,loadPdvMediaGeometry} from "./continuous-counting-profile";
import {normalizedAttention} from "./attended-context";

/** Existing web runtime only. No Python, FFmpeg, local video or dedicated host. */
export async function runCurrentPdvTemporalSequence(raw:unknown){
 if(process.env.PDV_TEMPORAL_API_ENABLED!=="true")return {status:"off" as const};
 // Never consume a durable paid-attempt permit when the OpenAI credential is absent.
 // Pending sessions remain untouched until the production secret is available.
 if(!process.env.OPENAI_API_KEY?.trim())return {status:"off" as const};
 const sequence=pdvTemporalSequenceSchema.parse(raw),admin=createAdminClient();
 if(!await authorizeTemporalIngestion(admin,sequence))return {status:"denied" as const};
 // Existing completed sessions keep their original mask context.
 const prior=await admin.from("pdv_temporal_sessions").select("visual,state").eq("organization_id",sequence.organizationId).eq("camera_id",sequence.cameraId).eq("session_id",sequence.sessionId).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
 if(prior.error)return {status:"unavailable" as const};
 if(sequence.localReceipt&&prior.data?.state==="pending"){
  const joint=await admin.rpc("pdv_legacy_multipart_live_v1",{p_org:sequence.organizationId,p_clip:sequence.sessionId}).abortSignal(AbortSignal.timeout(3000));
  if(!joint.error&&joint.data===true){
   await admin.from("pdv_temporal_sessions").update({retry_after:new Date(Date.now()+300000).toISOString()}).eq("organization_id",sequence.organizationId).eq("session_id",sequence.sessionId).eq("camera_id",sequence.cameraId).eq("digest",temporalVisualDigest(sequence)).eq("state","pending").abortSignal(AbortSignal.timeout(5000));
   return {status:"deferred" as const};
  }
 }
 const expected=prior.data?.visual?.zoneContext;
 const zone=await resolveTemporalZone(admin,sequence,sequence.version===2?{expectedContext:expected}:expected?{expectedContext:expected}:{analysis:true});if(!zone)return {status:"denied" as const};
 if(zone.deferUntil){
  await admin.from("pdv_temporal_sessions").update({retry_after:new Date(zone.deferUntil).toISOString()}).eq("organization_id",sequence.organizationId).eq("camera_id",sequence.cameraId).eq("session_id",sequence.sessionId).eq("digest",temporalVisualDigest(sequence)).eq("state","pending").abortSignal(AbortSignal.timeout(5000));
  return {status:"deferred" as const};
 }
 const authorize=async(s:typeof sequence)=>await authorizeTemporalIngestion(admin,s)&&sameTemporalZone((await resolveTemporalZone(admin,s,{expectedContext:zone.context}))?.context,zone.context);
 const rpc=async(name:string,args:Record<string,unknown>)=>{const r=await admin.rpc(name,args).abortSignal(AbortSignal.timeout(5000));return {data:r.data,error:r.error};};
 const storage=makeTemporalStorage(rpc,sequence.organizationId);
 const continuousPassage=await loadContinuousCountingProfile(admin,sequence);
 const mediaGeometry=continuousPassage?await loadPdvMediaGeometry(admin,sequence):undefined;
 return processPdvTemporalSession(sequence,{enabled:true,authorize,zoneContext:zone.context,storage:{...storage,commitVisual:async(s,d,l,v)=>await authorize(s)&&await storage.commitVisual(s,d,l,v)},analyze:(s,images,opts)=>analyzePdvTemporalSequence(s,images,{...opts,sharedCounter:!!zone.additionalPolygons?.length,continuousPassage,attendedAttention:continuousPassage&&zone.attendedPolygon?normalizedAttention(zone.polygon,zone.attendedPolygon):undefined}),
  resolveFrames:async(s,signal)=>{
   const {data,error}=await admin.from("pdv_temporal_sessions").select("frames,digest,expires_at").eq("organization_id",s.organizationId).eq("session_id",s.sessionId).eq("camera_id",s.cameraId).abortSignal(signal).maybeSingle();
   if(error||!data||data.digest!==temporalVisualDigest(s)||!(Date.parse(data.expires_at)>Date.now())||!Array.isArray(data.frames)||data.frames.length!==s.frames.length)throw new Error("pdv_temporal_frames_unavailable");
   const base=new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"");
   if(base.protocol!=="https:")throw new Error("pdv_temporal_storage_invalid");
   // Validate the entire immutable manifest before signing or downloading any
   // private object. The aggregate byte budget is declared and later rechecked.
   let declaredBytes=0;
   for(const [i,frame] of data.frames.entries()){
    if(!frame||frame.evidenceId!==s.frames[i]?.evidenceId||
       typeof frame.sha256!=="string"||!/^[a-f0-9]{64}$/.test(frame.sha256)||
       frame.storagePath!==`${s.organizationId}/${s.sessionId}/${frame.evidenceId}/${frame.sha256}.jpg`||
       !Number.isInteger(frame.byteSize)||frame.byteSize<1||frame.byteSize>256*1024)
      throw new Error("pdv_temporal_frames_invalid");
    declaredBytes+=frame.byteSize;
   }
   if(declaredBytes>2500*1024)throw new Error("pdv_temporal_image_limit");
   // The old serial 64x signed URL + cross-region download + masking exceeded
   // the 15s preprocessing deadline. Six workers avoid 64 roundtrips in series.
   // The supervisor preserves input order and aborts all siblings on failure.
   let actualBytes=0;
   return mapTemporalFramesBounded(data.frames,6,signal,async(frame,i,workerSignal)=>{
    const ttl=temporalEvidenceTtl(data.expires_at);if(ttl<1)throw new Error("pdv_temporal_frames_expired");
    const signed=await admin.storage.from(PDV_TEMPORAL_BUCKET).createSignedUrl(frame.storagePath,ttl);
    if(workerSignal.aborted)throw new Error("pdv_temporal_zone_deadline");
    if(signed.error||!signed.data)throw new Error("pdv_temporal_storage_unavailable");
    const url=new URL(signed.data.signedUrl);
    if(url.origin!==base.origin||!url.pathname.startsWith(`/storage/v1/object/sign/${PDV_TEMPORAL_BUCKET}/`))
     throw new Error("pdv_temporal_storage_invalid");
    const response=await fetch(url,{signal:workerSignal,redirect:"error"});
    if(!response.ok||!response.body)throw new Error("pdv_temporal_download_failed");
    const chunks:Buffer[]=[];let size=0;
    for await(const chunk of response.body as unknown as AsyncIterable<Uint8Array>){
     size+=chunk.length;actualBytes+=chunk.length;
     if(size>256*1024||actualBytes>2500*1024)throw new Error("pdv_temporal_image_limit");
     chunks.push(Buffer.from(chunk));
    }
    const bytes=Buffer.concat(chunks);
    if(size!==frame.byteSize||createHash("sha256").update(bytes).digest("hex")!==frame.sha256)
     throw new Error("pdv_temporal_digest_invalid");
    // Source storage remains at 2.5 MiB. The already masked focused PNG
    // is transient and bounded independently below the 8 MiB provider cap.
    const outputLimit=continuousPassage?96*1024:Math.min(262144,Math.floor(2500*1024/s.frames.length));
    const masked=await maskTemporalZoneImage(bytes,zone,workerSignal,outputLimit,s.version===2&&s.localReceipt?.provider==="syndata",continuousPassage,mediaGeometry,continuousPassage&&!!zone.attendedPolygon);
    if(workerSignal.aborted)throw new Error("pdv_temporal_zone_deadline");
    return {evidenceId:s.frames[i]!.evidenceId,dataUrl:`data:image/png;base64,${masked.toString("base64")}`};
   });
  }});
}
/** Cron recovery never imports the experimental Linux executor. */
export async function runCurrentPdvTemporalCycle(){
 const org=process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID;
 if(process.env.PDV_TEMPORAL_API_ENABLED!=="true")return {status:"off"};
 const admin=createAdminClient(),now=new Date().toISOString();
 const orgs=new Set<string>();
 if(org)orgs.add(org);
 if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED==="true"){
  const gates=await admin.from("pdv_temporal_gates").select("organization_id").eq("enabled",true).limit(101);
  if(!gates.error&&gates.data&&gates.data.length<=100)for(const g of gates.data)orgs.add(String(g.organization_id));
 }
 if(!orgs.size)return {status:"off"};
 const {data,error}=await admin.from("pdv_temporal_sessions").select("sequence,session_id,digest,organization_id").in("organization_id",[...orgs]).in("state",["pending","leased"]).gt("expires_at",now).lte("retry_after",now).order("created_at").limit(5).abortSignal(AbortSignal.timeout(5000));
 if(error)return {status:"unavailable"};if(!data?.length)return {status:"idle"};
 for(const row of data){
  const result=await runCurrentPdvTemporalSequence(row.sequence).catch(()=>({status:"invalid" as const}));
  if(result.status==="deferred")continue;
  if(result.status!=="denied"&&result.status!=="invalid")return result;
  // A revoked oldest camera/zone cannot permanently starve the queue.
  await admin.from("pdv_temporal_sessions").update({retry_after:new Date(Date.now()+300000).toISOString()}).eq("organization_id",row.organization_id).eq("session_id",row.session_id).eq("digest",row.digest).or(`state.eq.pending,leased_until.lte.${new Date().toISOString()}`).abortSignal(AbortSignal.timeout(5000));
 }
 return {status:"denied"};
}

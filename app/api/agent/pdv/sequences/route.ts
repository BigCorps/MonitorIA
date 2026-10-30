import {createHash} from 'node:crypto';
import {parseAndroidTemporalEnvelope} from '@/src/pdv-legal/android-temporal-upload';
import {authorizeAndroidTemporalSession,androidTemporalConfig} from '@/src/pdv-legal/android-temporal';
import {after,NextResponse,type NextRequest} from "next/server";
import {authenticateAgent} from "@/src/lib/agent-auth";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {consumeRateLimit,rateLimitHeaders} from "@/src/lib/rate-limit";
import {authorizeTemporalIngestion,parseTemporalSubmission,storeTemporalSubmission,admitTemporalSubmission,PDV_TEMPORAL_MAX_REQUEST_BYTES} from "@/src/pdv-legal/temporal-ingestion";
import {runCurrentPdvTemporalSequence} from "@/src/pdv-legal/temporal-runtime";
import {makeTemporalStorage} from "@/src/pdv-legal/temporal-storage";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=120;
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
async function boundedJson(request:Request){
 if(!request.body)throw new Error();
 const reader=request.body.getReader(),chunks:Uint8Array[]=[];let bytes=0;
 let timer:ReturnType<typeof setTimeout>|undefined;const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("body_timeout")),5000);});
 try{for(;;){const {done,value}=await Promise.race([reader.read(),deadline]);if(done)break;bytes+=value.length;if(bytes>PDV_TEMPORAL_MAX_REQUEST_BYTES){await reader.cancel();throw new Error();}chunks.push(value);}}
 catch(error){void reader.cancel().catch(()=>undefined);throw error;}finally{clearTimeout(timer);reader.releaseLock();}
 const raw=Buffer.concat(chunks);return {value:JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)) as unknown,sha256:createHash("sha256").update(raw).digest("hex")};
}
/** Separate PDV ingress: ordinary event frame limits remain unchanged. */
export async function POST(request:NextRequest){
 if(process.env.PDV_TEMPORAL_API_ENABLED!=="true")return reply({error:"pdv_unavailable"},404);
 const agent=await authenticateAgent(request);if(!agent)return reply({error:"unauthorized"},401);
 try{
  const limit=await consumeRateLimit({scope:"pdv-temporal-ingestion",subject:agent.id,limit:6,windowSeconds:60});
  const orgLimit=await consumeRateLimit({scope:"pdv-temporal-ingestion-org",subject:agent.organizationId,limit:6,windowSeconds:60});
  if(!orgLimit.allowed)return NextResponse.json({error:"too_many_requests"},{status:429,headers:{...rateLimitHeaders(orgLimit),"Cache-Control":"private, no-store"}});
  if(!limit.allowed)return NextResponse.json({error:"too_many_requests"},{status:429,headers:{...rateLimitHeaders(limit),"Cache-Control":"private, no-store"}});
 }catch{return reply({error:"pdv_unavailable"},503);}
 let raw:unknown,submissionSha256:string;
 try{const body=await boundedJson(request);raw=body.value;submissionSha256=body.sha256;}catch{return reply({error:"invalid_sequence"},400);}
 const cameraId=raw&&typeof raw==="object"&&"sequence" in raw&&(raw as {sequence?:unknown}).sequence&&typeof (raw as {sequence:unknown}).sequence==="object"?((raw as {sequence:{cameraId?:unknown}}).sequence.cameraId):null;
 if(typeof cameraId!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(cameraId))return reply({error:"invalid_sequence"},400);
 let android:ReturnType<typeof parseAndroidTemporalEnvelope>["android"]|null=null;
 if(agent.androidAuthorization){try{const parsed=parseAndroidTemporalEnvelope(raw);android=parsed.android;raw={sequence:parsed.sequence,images:parsed.images};}catch{return reply({error:"invalid_sequence"},400);}}
 const pathCamera=new URL(request.url).pathname.match(/^\/api\/agent\/android\/cameras\/([^/]+)\/pdv\/sequences$/)?.[1];
 if(agent.androidAuthorization&&pathCamera!==cameraId)return reply({error:'invalid_sequence'},400);
 const admin=createAdminClient(),signal=AbortSignal.timeout(5000);
 const [link,camera]=await Promise.all([
  admin.from("agent_cameras").select("camera_id").eq("agent_id",agent.id).eq("camera_id",cameraId).eq("enabled",true).abortSignal(signal).maybeSingle(),
  admin.from("cameras").select("id").eq("organization_id",agent.organizationId).eq("site_id",agent.siteId).eq("id",cameraId).abortSignal(signal).maybeSingle(),
 ]);
 if(link.error||camera.error||!link.data||!camera.data)return reply({error:"pdv_unavailable"},404);
 let parsed:ReturnType<typeof parseTemporalSubmission>;
 try{parsed=parseTemporalSubmission(raw,agent.organizationId,cameraId);}catch{return reply({error:"invalid_sequence"},400);}
 if(agent.androidAuthorization&&android){
  const prior=await admin.from('android_pdv_sequence_receipts').select('agent_id,camera_id,capture_session_id,body_sha256,context').eq('organization_id',agent.organizationId).eq('sequence_id',parsed.sequence.sessionId).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
  if(prior.error)return reply({error:'pdv_unavailable'},503);
  if(prior.data){
   if(prior.data.agent_id!==agent.id||prior.data.camera_id!==cameraId||prior.data.capture_session_id!==android.captureSessionId||prior.data.body_sha256!==submissionSha256)return reply({error:'sequence_conflict'},409);
   return reply({ok:true,status:'queued',sessionId:parsed.sequence.sessionId,durable:true,submissionSha256,acceptedCameraId:cameraId,organizationId:agent.organizationId,captureSessionId:android.captureSessionId},202);
  }
 }
 if(agent.androidAuthorization){
  const config=await androidTemporalConfig(admin,agent,cameraId);
  if(!android||!config||config.scopeRevision!==android.scopeRevision||!await authorizeAndroidTemporalSession(admin,agent,cameraId,android.captureSessionId,parsed.sequence.startedAt,parsed.sequence.endedAt))return reply({error:'pdv_unavailable'},404);
  // The Android upload never certifies timing/coverage/quantities.
  if(parsed.sequence.coverage.sessionComplete)return reply({error:'invalid_sequence'},400);
  if(android.sourceTiming.frames.length!==parsed.images.length||android.sourceTiming.frames.some((f,i)=>f.evidenceId!==parsed.images[i]?.evidenceId||f.sha256!==parsed.images[i]?.sha256))return reply({error:'invalid_sequence'},400);
  const pts=android.sourceTiming.frames.map(f=>f.sourcePtsNs===null?null:BigInt(f.sourcePtsNs));
  if(pts.some((p,i)=>p!==null&&i>0&&pts[i-1]!==null&&p<=pts[i-1]!))return reply({error:'invalid_sequence'},400);
  if(Date.parse(parsed.sequence.endedAt)-Date.parse(parsed.sequence.startedAt)!==android.monotonicEndMs-android.monotonicStartMs)return reply({error:'invalid_sequence'},400);
 }
 if(!await authorizeTemporalIngestion(admin,parsed.sequence))return reply({error:"pdv_unavailable"},404);
 try{
  const rpc=async(name:string,args:Record<string,unknown>)=>{const r=await admin.rpc(name,args).abortSignal(AbortSignal.timeout(5000));return {data:r.data,error:r.error};};
  const storage=makeTemporalStorage(rpc,agent.organizationId);
  const admission=await admitTemporalSubmission(parsed,(sequence,bytes,frames)=>storage.reserveUpload(sequence,bytes,frames),
    ()=>storeTemporalSubmission(admin,parsed,async(sequence,frames)=>{
     if(!android)return storage.registerSequence(sequence,frames);
     const {temporalVisualDigest}=await import('@/src/pdv-legal/temporal-session-executor');
     const result=await admin.rpc('android_pdv_register_sequence',{p_org:agent.organizationId,p_agent:agent.id,p_camera:cameraId,p_capture:android.captureSessionId,p_session:sequence.sessionId,p_digest:temporalVisualDigest(sequence),p_sequence:sequence,p_frames:frames,p_body_sha:submissionSha256!,p_context:android}).abortSignal(AbortSignal.timeout(5000));
     if(result.error){if(result.error.code==='23514')throw new Error('android_temporal_conflict');throw new Error('pdv_temporal_storage_unavailable');}
     return result.data===true;
   }));
  if(admission.status==="limited")return reply({error:"upload_limit"},429);
  const registered=admission.status==="registered";
  if(registered)after(async()=>{await runCurrentPdvTemporalSequence(parsed.sequence).catch(()=>undefined);
   if(process.env.PDV_TEMPORAL_RECONCILIATION_ENABLED==='true'){const {runCurrentPdvTemporalReconciliationCycle}=await import('@/src/pdv-legal/temporal-reconciliation-runtime');await runCurrentPdvTemporalReconciliationCycle(admin);}});
  return registered?reply({ok:true,status:"queued",sessionId:parsed.sequence.sessionId,...(android?{durable:true,submissionSha256:submissionSha256!,acceptedCameraId:cameraId,organizationId:agent.organizationId,captureSessionId:android.captureSessionId}:{})},202):reply({error:"sequence_conflict"},409);
 }catch(error){return error instanceof Error&&error.message==='android_temporal_conflict'?reply({error:'sequence_conflict'},409):reply({error:"pdv_unavailable"},503);}
}

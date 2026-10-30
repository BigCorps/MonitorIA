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
 try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>PDV_TEMPORAL_MAX_REQUEST_BYTES){await reader.cancel();throw new Error();}chunks.push(value);}}
 finally{reader.releaseLock();}
 return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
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
 let raw:unknown;
 try{raw=await boundedJson(request);}catch{return reply({error:"invalid_sequence"},400);}
 const cameraId=raw&&typeof raw==="object"&&"sequence" in raw&&(raw as {sequence?:unknown}).sequence&&typeof (raw as {sequence:unknown}).sequence==="object"?((raw as {sequence:{cameraId?:unknown}}).sequence.cameraId):null;
 if(typeof cameraId!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(cameraId))return reply({error:"invalid_sequence"},400);
 const admin=createAdminClient(),signal=AbortSignal.timeout(5000);
 const [link,camera]=await Promise.all([
  admin.from("agent_cameras").select("camera_id").eq("agent_id",agent.id).eq("camera_id",cameraId).eq("enabled",true).abortSignal(signal).maybeSingle(),
  admin.from("cameras").select("id").eq("organization_id",agent.organizationId).eq("site_id",agent.siteId).eq("id",cameraId).abortSignal(signal).maybeSingle(),
 ]);
 if(link.error||camera.error||!link.data||!camera.data)return reply({error:"pdv_unavailable"},404);
 let parsed:ReturnType<typeof parseTemporalSubmission>;
 try{parsed=parseTemporalSubmission(raw,agent.organizationId,cameraId);}catch{return reply({error:"invalid_sequence"},400);}
 if(!await authorizeTemporalIngestion(admin,parsed.sequence))return reply({error:"pdv_unavailable"},404);
 try{
  const rpc=async(name:string,args:Record<string,unknown>)=>{const r=await admin.rpc(name,args).abortSignal(AbortSignal.timeout(5000));return {data:r.data,error:r.error};};
  const storage=makeTemporalStorage(rpc,agent.organizationId);
  const admission=await admitTemporalSubmission(parsed,(sequence,bytes,frames)=>storage.reserveUpload(sequence,bytes,frames),
    ()=>storeTemporalSubmission(admin,parsed,(sequence,frames)=>storage.registerSequence(sequence,frames)));
  if(admission.status==="limited")return reply({error:"upload_limit"},429);
  const registered=admission.status==="registered";
  if(registered)after(async()=>{await runCurrentPdvTemporalSequence(parsed.sequence).catch(()=>undefined);});
  return registered?reply({ok:true,status:"queued",sessionId:parsed.sequence.sessionId},202):reply({error:"sequence_conflict"},409);
 }catch{return reply({error:"pdv_unavailable"},503);}
}

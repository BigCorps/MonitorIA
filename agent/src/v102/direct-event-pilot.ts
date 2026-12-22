import {createHash} from "node:crypto";
import {ApiError} from "../api.js";
import type {EventSubmissionResponse} from "../types.js";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Scope={organizationId:string;cameraId:string;agentId:string;storageOrigin:string;expiresAt?:string};
type Frame={label:string;imageBase64:string;byteSize:number;capturedAt:string;width:number|null;height:number|null;timeline?:Record<string,unknown>};
type Envelope={eventId:string;sessionId:string|null;startedAt:string;endedAt:string;localMetrics:Record<string,unknown>;frames:Frame[]};
type RequestJson=(path:string,body:unknown,timeoutMs:number)=>Promise<unknown>;

export function directEventPilotScope(cameraId:string,baseUrl:string,platform=process.platform,env:Record<string,string|undefined>=process.env,now=Date.now()):Scope|null{
 if((platform!=="linux"&&platform!=="win32")||baseUrl!=="https://monitoria.cam")return null;
 const windows=platform==="win32";
 const pilot=windows?null:localExpiringPilot(cameraId,env,now);
 if(pilot)return pilot;
 // Local opt-in only: the backend must separately authorize the exact
 // camera/installation in its revocable production scope table.
 const prefix=windows?"MONITORIA_DIRECT_EVENT_WINDOWS":"MONITORIA_DIRECT_EVENT_PRODUCTION";
 if(env[prefix+"_ENABLED"]==="1"){
  try{
   const raw=env[prefix+"_SCOPES"]??"";
   if(raw.length>16384)return null;
   const scopes:unknown=JSON.parse(raw);
   if(!Array.isArray(scopes)||scopes.length<1||scopes.length>64)return null;
   const seen=new Set<string>();let match:Scope|null=null;
   for(const v of scopes){
    if(!v||Object.keys(v).sort().join(",")!=="agentId,cameraId,organizationId,storageOrigin"||
       ![v.organizationId,v.agentId,v.cameraId].every(x=>typeof x==="string"&&uuid.test(x))||typeof v.storageOrigin!=="string")return null;
    const origin=new URL(v.storageOrigin),id=v.cameraId.toLowerCase();
    if(origin.protocol!=="https:"||origin.origin!==v.storageOrigin||
       (windows&&origin.origin!=="https://xwejfayeackbrilipgrj.supabase.co")||seen.has(id))return null;
    seen.add(id);
    if(v.cameraId===cameraId)match=v as Scope;
   }
   return match;
  }catch{return null;}
 }
 return null;
}
function localExpiringPilot(cameraId:string,env:Record<string,string|undefined>,now:number):Scope|null{
 if(env.MONITORIA_DIRECT_EVENT_PILOT_ENABLED!=="1")return null;
 try{
  const raw=env.MONITORIA_DIRECT_EVENT_PILOT_SCOPE??"";
  if(raw.length>2048)return null;
  const s=JSON.parse(raw) as Scope;
  if(!s||Object.keys(s).sort().join(",")!=="agentId,cameraId,expiresAt,organizationId,storageOrigin"||
     !uuid.test(s.organizationId)||!uuid.test(s.agentId)||!uuid.test(s.cameraId)||s.cameraId!==cameraId)return null;
  const origin=new URL(s.storageOrigin),expires=Date.parse(s.expiresAt??"");
  if(origin.protocol!=="https:"||origin.origin!==s.storageOrigin||!Number.isFinite(expires)||expires<=now||expires>now+48*3600000)return null;
  return s;
 }catch{return null;}
}
function validAck(data:unknown):data is EventSubmissionResponse{
 if(!data||typeof data!=="object")return false;
 const d=data as Record<string,unknown>;
 return d.ok===true&&typeof d.analysisJobId==="string"&&uuid.test(d.analysisJobId)&&
 typeof d.pending==="boolean"&&typeof d.duplicate==="boolean";
}

/** Returns null for an unavailable/invalid transport only. The caller retains
 * the original prepared JPEGs and same eventId for the Base64 request.
 * Never suppress a definitive auth/entitlement rejection from MonitorIA. */
export async function tryDirectEventPilot(scope:Scope, envelope:Envelope, request:RequestJson, put:typeof fetch=fetch):Promise<EventSubmissionResponse|null>{
 const endpoint="/api/agent/v2/cameras/"+encodeURIComponent(scope.cameraId)+"/events";
 try{
  if(!uuid.test(envelope.eventId)||envelope.frames.length<1||envelope.frames.length>4||
    new Set(envelope.frames.map(f=>f.label)).size!==envelope.frames.length)return null;
  const prepared=envelope.frames.map(f=>{
   const {imageBase64,...metadata}=f,bytes=Buffer.from(imageBase64,"base64");
   if(!["start","peak","end","extra"].includes(f.label)||bytes.length!==f.byteSize||bytes.length<1024||bytes.length>2*1024*1024)
    throw Error("direct_frame_invalid");
   return {metadata:{...metadata,sha256:createHash("sha256").update(bytes).digest("hex")},bytes};
  });
  if(prepared.reduce((sum,f)=>sum+f.bytes.length,0)>3*1024*1024)return null;
  const ticket=await request(endpoint+"/direct/prepare",{...envelope,frames:prepared.map(f=>f.metadata)},20000) as {ok?:unknown;directGrantId?:unknown;confirmUntil?:unknown;uploads?:unknown}|null;
  if(!ticket||ticket.ok!==true||typeof ticket.directGrantId!=="string"||!uuid.test(ticket.directGrantId)||
    typeof ticket.confirmUntil!=="string"||!(Date.parse(ticket.confirmUntil)>Date.now())||
    !Array.isArray(ticket.uploads)||ticket.uploads.length!==prepared.length)return null;
  const targets=new Map<string,URL>();
  for(const u of ticket.uploads){
   if(!u||typeof u.label!=="string"||typeof u.url!=="string"||targets.has(u.label))return null;
   const frame=prepared.find(f=>f.metadata.label===u.label);if(!frame)return null;
   const path=[scope.organizationId,scope.cameraId,scope.agentId,envelope.eventId,ticket.directGrantId,
     u.label+"-"+frame.metadata.sha256+".jpg"].join("/");
   const target=new URL(u.url);
   if(target.protocol!=="https:"||target.origin!==scope.storageOrigin||target.username||target.password||target.hash||
     target.pathname!=="/storage/v1/object/upload/sign/event-keyframe-staging/"+path||!target.searchParams.get("token"))return null;
   targets.set(u.label,target);
  }
  // All ticket URLs must be checked BEFORE sending any bytes. No MonitorIA bearer,
  // proof header or redirect is ever sent to Storage. Limit concurrency/timeout.
  const uploaded=await Promise.allSettled(prepared.map(async f=>{
   const form=new FormData();
   form.append("file",new Blob([new Uint8Array(f.bytes)],{type:"image/jpeg"}),f.metadata.label+".jpg");
   form.append("cacheControl","3600");
   const response=await put(targets.get(f.metadata.label)!,{method:"PUT",body:form,headers:{"x-upsert":"false"},redirect:"error",signal:AbortSignal.timeout(15000)});
   await response.body?.cancel().catch(()=>{});
   if(!response.ok)throw Error("direct_put_failed");
  }));
  if(uploaded.some(r=>r.status!=="fulfilled")||!(Date.parse(ticket.confirmUntil)>Date.now()))return null;
  const ack=await request(endpoint,{eventId:envelope.eventId,directGrantId:ticket.directGrantId},60000);
  return validAck(ack)?ack:null;
 }catch(error){
  if(error instanceof ApiError&&(error.status===401||error.status===403))throw error;
  return null;
 }
}

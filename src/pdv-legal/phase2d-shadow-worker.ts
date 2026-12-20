import {createHash,randomUUID,sign,type KeyObject} from "node:crypto";
import {SHADOW_ORIGIN,SHADOW_PATH,shadowSigningMessage} from "./phase2d-shadow-transport";
import {parseSaleGallery,SALE_GALLERY_ROLES} from "./sale-display-gallery-policy";

const MAX_VIDEO=16*1024*1024; // Restrict this one pilot; no general media queue.
const MAX_CONTROL=8192;
const UUID="[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
const PATH=new RegExp("^/storage/v1/s3/pdv-sale-clips/"+UUID+"/"+UUID+"/"+UUID+"\\.mp4$");
const JOB=new RegExp("^"+UUID+"$"),ETAG=/^"[a-fA-F0-9]{32}(-[0-9]+)?"$/,HASH=/^[a-f0-9]{64}$/;
const digest=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
type WorkerDeps={
 fetch:typeof fetch;
 inspect:(video:Buffer,requested:number)=>{contentSha256:string;actualDurationSeconds:number;byteSize:number}|null;
 extract:(video:Buffer,actual:number)=>Promise<{offsetMs:number;bytes:Buffer}[]>;
 clock?:()=>number;
};
type Result={status:"SHADOW_PASSED"|"SHADOW_STOPPED";stage:string;requests:number;customerWrites:0};
function object(v:unknown):Record<string,unknown>|null{return v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;}
async function bounded(res:Response,max:number,exact?:number):Promise<Buffer>{
 const len=res.headers.get("content-length");
 if(len!==null&&(!/^\d{1,9}$/.test(len)||Number(len)>max||exact!==undefined&&Number(len)!==exact))throw Error("invalid_size");
 if(!res.body)throw Error("missing_body");
 const chunks:Uint8Array[]=[];let total=0;const reader=res.body.getReader();
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;
   if(total>max)throw Error("size_limit");chunks.push(value);}
  if(exact!==undefined&&exact!==total)throw Error("wrong_size");
  return Buffer.concat(chunks,total);
 }catch(e){void reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
}
/** The same exact origin, path, ETag, expiry, bounded download and SHA-256
 * guard used by the homologated shadow worker. Never accepts user URLs. */
export async function downloadVerifiedPhase2dVideo(g:{url:string;expiresAt:string;byteSize:number;sha256:string;etag:string},fetcher:typeof fetch,clock:()=>number=Date.now,beforeDownload:()=>void=()=>{}):Promise<Buffer>{
 if(!Number.isSafeInteger(g.byteSize)||g.byteSize<10000||g.byteSize>MAX_VIDEO||!HASH.test(g.sha256)||!ETAG.test(g.etag))throw Error("grant_rejected");
  const until=Date.parse(g.expiresAt),u=new URL(g.url),params=u.searchParams;
  const signingTime=params.get("X-Amz-Date")??"";
  const match=/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(signingTime);
  const signedAt=match?Date.parse(match[1]+"-"+match[2]+"-"+match[3]+"T"+match[4]+":"+match[5]+":"+match[6]+"Z"):NaN;
  const names=[...params.keys()],allow=new Set(["X-Amz-Algorithm","X-Amz-Credential","X-Amz-Date","X-Amz-Expires","X-Amz-SignedHeaders","X-Amz-Signature","X-Amz-Content-Sha256","x-id"]);
  if(u.href!==g.url||u.origin!=="https://xwejfayeackbrilipgrj.storage.supabase.co"||!PATH.test(u.pathname)||u.username||u.password||u.hash||
   names.some(n=>!allow.has(n))||new Set(names).size!==names.length||
   params.get("X-Amz-Algorithm")!=="AWS4-HMAC-SHA256"||params.get("X-Amz-SignedHeaders")!=="host;if-match"||
   !HASH.test(params.get("X-Amz-Signature")??"")||!params.get("X-Amz-Credential")||
   !/^[1-9][0-9]?$/.test(params.get("X-Amz-Expires")??"")||Number(params.get("X-Amz-Expires"))>60||
   params.has("x-id")&&params.get("x-id")!=="GetObject"||
   params.has("X-Amz-Content-Sha256")&&params.get("X-Amz-Content-Sha256")!=="UNSIGNED-PAYLOAD"||
   signedAt+Number(params.get("X-Amz-Expires"))*1000!==until||!(until>clock()&&until<=clock()+60000))throw Error("destination_rejected");
  beforeDownload();
  const response=await fetcher(g.url,{method:"GET",headers:{"If-Match":g.etag,"Accept-Encoding":"identity"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(Math.max(1,Math.min(20000,until-clock())))});
  if(response.status!==200||response.redirected||response.headers.get("etag")!==g.etag||
   response.headers.get("content-type")?.split(";")[0]?.trim()!=="video/mp4"||
   (response.headers.has("content-encoding")&&response.headers.get("content-encoding")!=="identity"))throw Error("media_rejected");
  const video=await bounded(response,MAX_VIDEO,g.byteSize);
  if(digest(video)!==g.sha256){video.fill(0);throw Error("media_hash");}
  return video;
}

/** One explicit job only; no retry, polling, cron, customer storage write,
 * filesystem output, raw URL or image in result. Not a live VM entrypoint. */
export async function runPhase2dShadowWorker(jobId:string,key:KeyObject,deps:WorkerDeps):Promise<Result>{
 let stage="config",requests=0,video:Buffer|undefined;
 const result=(status:Result["status"]):Result=>({status,stage,requests,customerWrites:0});
 const clock=deps.clock??Date.now;
 try{
  if(!JOB.test(jobId)||key.type!=="private"||key.asymmetricKeyType!=="ed25519")return result("SHADOW_STOPPED");
  async function post(body:unknown){
   const raw=Buffer.from(JSON.stringify(body)),time=String(clock()),nonce=randomUUID(),hash=digest(raw);
   const signature=sign(null,Buffer.from(shadowSigningMessage(time,nonce,hash)),key).toString("base64");
   requests++;
   const res=await deps.fetch(SHADOW_ORIGIN+SHADOW_PATH,{method:"POST",headers:{"Content-Type":"application/json","X-MonitorIA-2D-Time":time,"X-MonitorIA-2D-Id":nonce,"X-MonitorIA-2D-Body-Sha256":hash,"X-MonitorIA-2D-Signature":signature},body:raw,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000)});
   if(res.status!==200||res.redirected||!res.headers.get("cache-control")?.includes("no-store"))throw Error("control_rejected");
   return object(JSON.parse((await bounded(res,MAX_CONTROL)).toString("utf8")));
  }
  stage="claim";
  const g=await post({action:"claim",jobId});
  if(!g||g.code!=="shadow_granted"||typeof g.leaseId!=="string"||!JOB.test(g.leaseId)||typeof g.url!=="string"||
   typeof g.sha256!=="string"||!HASH.test(g.sha256)||typeof g.etag!=="string"||!ETAG.test(g.etag)||
   typeof g.byteSize!=="number"||!Number.isInteger(g.byteSize)||g.byteSize<10000||g.byteSize>MAX_VIDEO||
   typeof g.requestedDurationSeconds!=="number"||!(g.requestedDurationSeconds>=1&&g.requestedDurationSeconds<=180)||typeof g.expiresAt!=="string")throw Error("grant_rejected");
  video=await downloadVerifiedPhase2dVideo({url:g.url,expiresAt:g.expiresAt,byteSize:g.byteSize,sha256:g.sha256,etag:g.etag},deps.fetch,clock,()=>{stage="download";requests++;});
  stage="inspect";const info=deps.inspect(video,g.requestedDurationSeconds);
  if(!info||info.contentSha256!==g.sha256||info.byteSize!==g.byteSize)throw Error("media_invalid");
  stage="extract";const frames=await deps.extract(video,info.actualDurationSeconds);
  const gallery=parseSaleGallery({version:1,videoSha256:info.contentSha256,frames:frames.map((f,i)=>({role:SALE_GALLERY_ROLES[i],offsetMs:f.offsetMs,sha256:digest(f.bytes),byteSize:f.bytes.length}))},info.contentSha256);
  for(const f of frames)f.bytes.fill(0);
  if(!gallery)throw Error("gallery_invalid");
  stage="complete";const completed=await post({action:"complete",jobId,leaseId:g.leaseId,videoSha256:info.contentSha256,byteSize:info.byteSize,gallery});
  if(completed?.code!=="shadow_verified")throw Error("complete_rejected");
  stage="verified";return result("SHADOW_PASSED");
 }catch{return result("SHADOW_STOPPED");}finally{video?.fill(0);}
}

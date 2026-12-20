import {createHash,createPublicKey,randomUUID,verify} from "node:crypto";
import type {SaleGallery} from "./sale-display-gallery-policy";

// Candidate only: no route, credentials, database connection or storage client.
// The authority adapter MUST implement the durable atomic contract below.
export const SHADOW_ORIGIN="https://monitoria.cam";
export const SHADOW_PATH="/api/internal/pdv/phase2d-shadow";
const STORAGE_ORIGIN="https://xwejfayeackbrilipgrj.storage.supabase.co";
const STORAGE_PREFIX="/storage/v1/s3/pdv-sale-clips/";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const NONCE=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const ETAG=/^"[a-fA-F0-9]{32}(-[0-9]+)?"$/;
const HASH=/^[a-f0-9]{64}$/;
const BODY_MAX=8192;
const REQUEST_SKEW=30000;
const BODY_TIMEOUT=5000;
const MAX_WINDOW=15*60000;
const MAX_LEASE=5*60000;
export type ShadowEnv=Readonly<Record<string,string|undefined>>;
export type ShadowProof={jobId:string;requestId:string;workerFingerprint:string;requestDeadline:number;windowDeadline:number};
export type ShadowGrant={
 jobId:string;leaseId:string;organizationId:string;cameraId:string;clipId:string;
 sha256:string;byteSize:number;etag:string;requestedDurationSeconds:number;leaseUntil:number;sourceUntil:number;authorityUntil:number;
};
export type ShadowCompletion=ShadowProof&{leaseId:string;videoSha256:string;byteSize:number;gallery:SaleGallery};
/** All methods fail closed on ambiguity/contention. No reads/writes of canonical
 * results except source/authorization reads with bounded transaction locks.
 * Claim consumes nonce and reserves the one fixed job from pending; seal
 * revalidates snapshot + authorization, consumes the grant exactly once and
 * changes granted to delivered BEFORE the URL leaves the handler. Complete
 * requires delivered + same worker/lease, canonical authorization, exact
 * locked source and expected gallery (including offsets/hash/size of each
 * frame), and consumes a fresh nonce atomically. Deadline checks use the DB
 * clock after locks. Expired/revoked/failed or lost response is never reissued.
 * No implementation of this interface may use a cached allow decision.
 */
export interface ShadowAuthority {
 claimAuthorized(proof:ShadowProof,leaseId:string):Promise<ShadowGrant|null>;
 sealDelivery(proof:ShadowProof,grant:ShadowGrant,urlUntil:number):Promise<boolean>;
 completeAuthorized(completion:ShadowCompletion):Promise<boolean>;
}
export interface ShadowDependencies {
 authority:ShadowAuthority;
 // Backend-only, GET-only signer; receives a server-derived canonical key.
 signGet(key:string,signingAt:Date,ttlSeconds:number,ifMatch:string):Promise<string>;
 parseGallery(raw:unknown,sourceSha:string):SaleGallery|null;
 clock?:()=>number;
}
export const shadowSigningMessage=(time:string,nonce:string,digest:string)=>
 JSON.stringify(["monitoria-2d-shadow-v1","POST",SHADOW_ORIGIN,SHADOW_PATH,time,nonce,digest]);
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const reply=(code:string,status:number,extra?:Record<string,unknown>)=>Response.json({code,...extra},{
 status,headers:{"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"},
});
function iso(raw:string|undefined):number{
 if(!raw)return NaN;
 const n=Date.parse(raw);
 return Number.isFinite(n)&&new Date(n).toISOString()===raw?n:NaN;
}
function config(env:ShadowEnv,now:number){
 if(env.VERCEL_ENV!=="production"||env.MONITORIA_2D_SHADOW_ENABLED!=="1"||!Number.isSafeInteger(now))return null;
 const from=iso(env.MONITORIA_2D_SHADOW_NOT_BEFORE),until=iso(env.MONITORIA_2D_SHADOW_UNTIL);
 const jobId=env.MONITORIA_2D_SHADOW_JOB_ID??"",encoded=env.MONITORIA_2D_SHADOW_PUBLIC_KEY??"";
 if(!(from<=now&&now<until&&until-from<=MAX_WINDOW)||!NONCE.test(jobId)||!/^[A-Za-z0-9+/]{59}=$/.test(encoded)||
  encoded===env.MONITORIA_2D_SYNTHETIC_PUBLIC_KEY)return null;
 try{
  const der=Buffer.from(encoded,"base64");
  if(der.length!==44||der.toString("base64")!==encoded)return null;
  const key=createPublicKey({key:der,type:"spki",format:"der"});
  if(key.asymmetricKeyType!=="ed25519")return null;
  return {jobId,until,key,fingerprint:hash(der)};
 }catch{return null;}
}
async function boundedBody(request:Request):Promise<Buffer|null>{
 const length=request.headers.get("content-length");
 if(length!==null&&(!/^\d{1,4}$/.test(length)||Number(length)>BODY_MAX))return null;
 if(!request.body)return null;
 const reader=request.body.getReader();const parts:Uint8Array[]=[];let size=0;
 let timer:ReturnType<typeof setTimeout>|undefined;
 const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("body_timeout")),BODY_TIMEOUT);});
 try{
  for(;;){const {done,value}=await Promise.race([reader.read(),timeout]);if(done)break;
   size+=value.length;if(size>BODY_MAX){void reader.cancel().catch(()=>{});return null;}parts.push(value);
  }
  return length===null||size===Number(length)?Buffer.concat(parts,size):null;
 }catch{void reader.cancel().catch(()=>{});return null;}finally{clearTimeout(timer);reader.releaseLock();}
}
function fields(value:unknown,keys:string[]):value is Record<string,unknown>{
 return !!value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
}
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v);
const bytesValid=(v:unknown):v is number=>integer(v)&&v>=10000&&v<=16*1024*1024;
function canonicalKey(g:ShadowGrant,proof:ShadowProof,leaseId:string,now:number):string|null{
 if(g.jobId!==proof.jobId||g.leaseId!==leaseId||![g.organizationId,g.cameraId,g.clipId].every(v=>UUID.test(v))||
  !HASH.test(g.sha256)||!ETAG.test(g.etag)||!bytesValid(g.byteSize)||!(g.requestedDurationSeconds>=1&&g.requestedDurationSeconds<=180)||![g.leaseUntil,g.sourceUntil,g.authorityUntil].every(integer)||
  g.leaseUntil<=now||g.leaseUntil-now>MAX_LEASE||g.sourceUntil<=now||g.authorityUntil<=now)return null;
 return [g.organizationId,g.cameraId,g.clipId].join("/")+".mp4";
}
function validUrl(raw:string,key:string,at:Date,ttl:number):boolean{
 try{
  const u=new URL(raw),p=u.searchParams;
  if(u.href!==raw||u.origin!==STORAGE_ORIGIN||u.pathname!==STORAGE_PREFIX+key||u.username||u.password||u.hash)return false;
  const allowed=new Set(["X-Amz-Algorithm","X-Amz-Credential","X-Amz-Date","X-Amz-Expires","X-Amz-SignedHeaders","X-Amz-Signature","X-Amz-Content-Sha256","x-id"]);
  const names=[...p.keys()];
  if(names.some(n=>!allowed.has(n))||new Set(names).size!==names.length)return false;
  const date=at.toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");
  return p.get("X-Amz-Algorithm")==="AWS4-HMAC-SHA256"&&p.get("X-Amz-Date")===date&&
   p.get("X-Amz-Expires")===String(ttl)&&p.get("X-Amz-SignedHeaders")==="host;if-match"&&
   !!p.get("X-Amz-Credential")&&HASH.test(p.get("X-Amz-Signature")??"")&&
   (!p.has("x-id")||p.get("x-id")==="GetObject")&&
   (!p.has("X-Amz-Content-Sha256")||p.get("X-Amz-Content-Sha256")==="UNSIGNED-PAYLOAD");
 }catch{return false;}
}
export async function handlePhase2dShadow(request:Request,env:ShadowEnv,deps:ShadowDependencies):Promise<Response>{
 try{
  const clock=deps.clock??Date.now,now=clock(),cfg=config(env,now);
  if(!cfg)return reply("disabled",404);
  const url=new URL(request.url);
  if(url.origin!==SHADOW_ORIGIN||url.pathname!==SHADOW_PATH||url.search||url.hash||url.username||url.password||
   request.method!=="POST"||request.headers.get("content-type")!=="application/json")return reply("invalid_request",400);
  const time=request.headers.get("x-monitoria-2d-time")??"",requestId=request.headers.get("x-monitoria-2d-id")??"";
  const digest=request.headers.get("x-monitoria-2d-body-sha256")??"",signature=request.headers.get("x-monitoria-2d-signature")??"";
  if(!/^\d{13}$/.test(time)||Math.abs(Number(time)-now)>REQUEST_SKEW||!NONCE.test(requestId)||!HASH.test(digest)||
   !/^[A-Za-z0-9+/]{86}==$/.test(signature))return reply("unauthorized",401);
  const sig=Buffer.from(signature,"base64");
  if(sig.length!==64||sig.toString("base64")!==signature||
   !verify(null,Buffer.from(shadowSigningMessage(time,requestId,digest)),cfg.key,sig))return reply("unauthorized",401);
  const body=await boundedBody(request);
  if(!body)return reply("body_limit",413);
  if(hash(body)!==digest)return reply("unauthorized",401);
  const checked=clock();
  const stillOpen=()=>{const n=clock(),current=config(env,n);return current!==null&&current.jobId===cfg.jobId&&current.fingerprint===cfg.fingerprint&&current.until===cfg.until&&Math.abs(Number(time)-n)<=REQUEST_SKEW;};
  if(!stillOpen())return reply("unauthorized",401);
  const proof:ShadowProof={jobId:cfg.jobId,requestId,workerFingerprint:cfg.fingerprint,requestDeadline:Number(time)+REQUEST_SKEW,windowDeadline:cfg.until};
  let val:unknown;
  try{val=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(body));}catch{return reply("invalid_json",400);}
  if(fields(val,["action","jobId"])&&val.action==="claim"&&val.jobId===cfg.jobId){
   const leaseId=randomUUID();
   const grant=await deps.authority.claimAuthorized(proof,leaseId);
   if(!grant||!stillOpen())return reply("unavailable",409);
   const signingNow=clock(),key=canonicalKey(grant,proof,leaseId,signingNow);
   if(!key)return reply("unavailable",409);
   const signingAt=new Date(Math.floor(signingNow/1000)*1000);
   const bound=Math.min(cfg.until,grant.leaseUntil,grant.sourceUntil,grant.authorityUntil);
   const ttl=Math.min(60,Math.floor((bound-signingAt.getTime())/1000));
   const urlUntil=signingAt.getTime()+ttl*1000;
   if(ttl<5||urlUntil-signingNow<5000)return reply("unavailable",409);
   const signed=await deps.signGet(key,signingAt,ttl,grant.etag);
   if(!validUrl(signed,key,signingAt,ttl)||!stillOpen()||urlUntil-clock()<5000)return reply("unavailable",409);
   if(!await deps.authority.sealDelivery(proof,grant,urlUntil)||!stillOpen()||urlUntil-clock()<5000)return reply("unavailable",409);
   return reply("shadow_granted",200,{leaseId,url:signed,byteSize:grant.byteSize,sha256:grant.sha256,etag:grant.etag,requestedDurationSeconds:grant.requestedDurationSeconds,expiresAt:new Date(urlUntil).toISOString()});
  }
  if(fields(val,["action","jobId","leaseId","videoSha256","byteSize","gallery"])&&val.action==="complete"&&val.jobId===cfg.jobId&&
   typeof val.leaseId==="string"&&NONCE.test(val.leaseId)&&typeof val.videoSha256==="string"&&HASH.test(val.videoSha256)&&bytesValid(val.byteSize)){
   const gallery=deps.parseGallery(val.gallery,val.videoSha256);
   if(!gallery)return reply("invalid_manifest",400);
   if(!stillOpen()||checked>proof.requestDeadline)return reply("unauthorized",401);
   if(!await deps.authority.completeAuthorized({...proof,leaseId:val.leaseId,videoSha256:val.videoSha256,byteSize:val.byteSize,gallery}))return reply("unavailable",409);
   return reply("shadow_verified",200);
  }
  return reply("invalid_action",400);
 }catch{return reply("unavailable",503);}
}

import {createPublicKey,verify,type KeyObject} from "node:crypto";
import {z} from "zod";
import sharp from "sharp";
import type {SupabaseClient} from "@supabase/supabase-js";
import {authorizeSaleGalleryClip,saleGalleryColumns,storeSaleGalleryFrames,type SaleGalleryRow} from "./sale-display-gallery";
import {parseSaleGallery} from "./sale-display-gallery-production-policy";
import {signPhase2dShadowGet} from "./phase2d-shadow-s3";
import {GALLERY_ORIGIN,GALLERY_PATH,GALLERY_BODY_MAX,GALLERY_UUID,GALLERY_HASH,galleryFields,galleryHash,gallerySigningMessage,boundedGalleryBody,validateGalleryResult} from "./phase2d-gallery-protocol";

const uuid=z.string().regex(GALLERY_UUID),hash=z.string().regex(GALLERY_HASH),iso=z.string().refine(s=>Number.isFinite(Date.parse(s)));
const snapSchema=z.object({clipId:uuid,organizationId:uuid,cameraId:uuid,agentId:uuid,zoneId:uuid,localModuleId:uuid.nullable(),
 branchCode:z.string().min(1).max(256),terminalId:z.string().min(1).max(256),saleId:z.string().min(1).max(256),
 sha256:hash,byteSize:z.number().int().min(10000).max(16*1024*1024),actualDurationSeconds:z.number().min(1).max(200),
 requestedStartAt:iso,requestedEndAt:iso,retryAt:iso,sourceUntil:iso,authorityUntil:iso,
 etag:z.string().regex(/^"[a-fA-F0-9]{32}(-[0-9]+)?"$/)}).passthrough();
const jobSchema=z.object({id:uuid,leaseId:uuid,state:z.enum(["leased","completing"]),deadline:iso,snapshot:snapSchema}).strict();
type Job=z.infer<typeof jobSchema>;
type DbFactory=()=>SupabaseClient;
type Env=Readonly<Record<string,string|undefined>>;
const response=(code:string,status=200,extra?:Record<string,unknown>)=>Response.json({code,...extra},{status,headers:{"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"}});
export function galleryWorkerKey(env:Env):{key:KeyObject;fingerprint:string}|null{
 if(env.VERCEL_ENV!=="production"||env.MONITORIA_2D_GALLERY_ENABLED!=="1")return null;
 const encoded=env.MONITORIA_2D_GALLERY_PUBLIC_KEY??"";
 if(!/^[A-Za-z0-9+/]{59}=$/.test(encoded)||encoded===env.MONITORIA_2D_SYNTHETIC_PUBLIC_KEY)return null;
 try{
  const der=Buffer.from(encoded,"base64");
  if(der.length!==44||der.toString("base64")!==encoded)return null;
  const key=createPublicKey({key:der,type:"spki",format:"der"});
  return key.asymmetricKeyType==="ed25519"?{key,fingerprint:galleryHash(der)}:null;
 }catch{return null;}
}
async function checkedRow(db:SupabaseClient,job:Job):Promise<SaleGalleryRow|null>{
 const s=job.snapshot;
 const r=await db.from("pdv_sale_clips").select(saleGalleryColumns).eq("id",s.clipId).eq("organization_id",s.organizationId).eq("camera_id",s.cameraId)
  .eq("agent_id",s.agentId).eq("content_sha256",s.sha256).eq("status","ready").is("display_gallery",null)
  .eq("display_gallery_retry_at",job.deadline).gt("expires_at",new Date().toISOString()).maybeSingle();
 if(r.error||!r.data)return null;
 const c=r.data as SaleGalleryRow;
 if(c.id!==s.clipId||c.organization_id!==s.organizationId||c.camera_id!==s.cameraId||c.agent_id!==s.agentId||c.zone_id!==s.zoneId||
  c.local_module_id!==s.localModuleId||c.branch_code!==s.branchCode||c.terminal_id!==s.terminalId||c.sale_id!==s.saleId||
  c.content_sha256!==s.sha256||Number(c.byte_size)!==s.byteSize||Date.parse(c.requested_start_at)!==Date.parse(s.requestedStartAt)||
  Date.parse(c.requested_end_at)!==Date.parse(s.requestedEndAt)||Date.parse(c.expires_at)!==Date.parse(s.sourceUntil)||
  Date.parse(c.display_gallery_retry_at)!==Date.parse(job.deadline)||Date.parse(s.retryAt)!==Date.parse(job.deadline))return null;
 return await authorizeSaleGalleryClip(db,c)?c:null;
}
export async function handleProductionGallery(request:Request,env:Env,dbFactory:DbFactory):Promise<Response>{
 const cfg=galleryWorkerKey(env);
 if(!cfg)return response("disabled",404);
 let images:Buffer[]|undefined;
 try{
  const url=new URL(request.url);
  if(url.origin!==GALLERY_ORIGIN||url.pathname!==GALLERY_PATH||url.search||url.hash||request.method!=="POST"||request.headers.get("content-type")!=="application/json")return response("invalid_request",400);
  const time=request.headers.get("x-monitoria-2d-time")??"",nonce=request.headers.get("x-monitoria-2d-id")??"",digest=request.headers.get("x-monitoria-2d-body-sha256")??"",signature=request.headers.get("x-monitoria-2d-signature")??"";
  const timely=()=>/^\d{13}$/.test(time)&&Math.abs(Number(time)-Date.now())<=30000;
  if(!timely()||!GALLERY_UUID.test(nonce)||!GALLERY_HASH.test(digest)||!/^[A-Za-z0-9+/]{86}==$/.test(signature))return response("unauthorized",401);
  const sig=Buffer.from(signature,"base64");
  if(sig.length!==64||sig.toString("base64")!==signature||!verify(null,Buffer.from(gallerySigningMessage(time,nonce,digest)),cfg.key,sig))return response("unauthorized",401);
  let raw:Buffer;
  try{raw=await boundedGalleryBody(request.body,request.headers.get("content-length"),GALLERY_BODY_MAX);}catch{return response("body_limit",413);}
  if(galleryHash(raw)!==digest||!timely())return response("unauthorized",401);
  let body:unknown;
  try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));}catch{return response("invalid_json",400);}finally{raw.fill(0);}
  const claim=galleryFields(body,["action"])&&body.action==="claim";
  const complete=galleryFields(body,["action","jobId","leaseId","videoSha256","byteSize","actualDurationSeconds","gallery","images"])&&body.action==="complete";
  if(!claim&&!complete)return response("invalid_action",400);
  const input=body as Record<string,unknown>;
  if(complete&&(!uuid.safeParse(input.jobId).success||!uuid.safeParse(input.leaseId).success||!hash.safeParse(input.videoSha256).success||
    !Number.isSafeInteger(input.byteSize)||typeof input.actualDurationSeconds!=="number"||!Number.isFinite(input.actualDurationSeconds)||!Array.isArray(input.images)))return response("invalid_result",400);
  const db=dbFactory(),rpc=await db.rpc("request_phase2d_gallery_v1",{p_action:claim?"claim":"begin",p_worker:cfg.fingerprint,p_time_ms:Number(time),p_nonce:nonce,p_job:claim?null:input.jobId,p_lease:claim?null:input.leaseId}).abortSignal(AbortSignal.timeout(3000));
  if(rpc.error||!rpc.data)return response("unavailable",409);
  if(claim&&rpc.data.state==="idle")return response("gallery_idle");
  const result=jobSchema.safeParse(rpc.data);
  if(!result.success)return response("unavailable",409);
  const job=result.data,s=job.snapshot,deadline=Date.parse(job.deadline);
  const advance=async(action:"seal"|"write"|"save",urlUntil:string|null,gallery:unknown)=>{
   const r=await db.rpc("advance_phase2d_gallery_v1",{p_action:action,p_worker:cfg.fingerprint,p_job:job.id,p_lease:job.leaseId,p_url_until:urlUntil,p_gallery:gallery}).abortSignal(AbortSignal.timeout(3000));
   return !r.error&&r.data===true;
  };
  if(claim){
   if(job.state!=="leased"||job.leaseId!==nonce||deadline-Date.now()<90000)return response("unavailable",409);
   if(!await checkedRow(db,job)||!timely())return response("unavailable",409);
   const signingAt=new Date(Math.floor(Date.now()/1000)*1000),ttl=Math.min(60,Math.floor((Math.min(deadline,Date.parse(s.sourceUntil),Date.parse(s.authorityUntil))-signingAt.getTime())/1000));
   const end=signingAt.getTime()+ttl*1000;
   if(ttl<5||end-Date.now()<5000)return response("unavailable",409);
   const signed=await signPhase2dShadowGet({accessKeyId:env.MONITORIA_2D_S3_ACCESS_KEY_ID??"",secretAccessKey:env.MONITORIA_2D_S3_SECRET_ACCESS_KEY??""},[s.organizationId,s.cameraId,s.clipId].join("/")+".mp4",signingAt,ttl,s.etag);
   if(!await advance("seal",new Date(end).toISOString(),null)||end-Date.now()<5000)return response("unavailable",409);
   return response("gallery_granted",200,{jobId:job.id,leaseId:job.leaseId,url:signed,sha256:s.sha256,byteSize:s.byteSize,etag:s.etag,requestedDurationSeconds:(Date.parse(s.requestedEndAt)-Date.parse(s.requestedStartAt))/1000,actualDurationSeconds:s.actualDurationSeconds,expiresAt:new Date(end).toISOString()});
  }
  if(job.state!=="completing"||job.id!==input.jobId||job.leaseId!==input.leaseId||s.sha256!==input.videoSha256||s.byteSize!==input.byteSize||
   Math.abs(s.actualDurationSeconds-Number(input.actualDurationSeconds))>0.2||deadline-Date.now()<30000)return response("invalid_result",409);
  const parsed=validateGalleryResult(input.gallery,s.sha256,s.actualDurationSeconds,input.images);
  if(!parsed)return response("invalid_result",400);
  images=parsed.bytes;
  for(const jpg of images){
   const image=sharp(jpg,{limitInputPixels:4194304,failOn:"warning"}),meta=await image.metadata();
   if(meta.format!=="jpeg"||!meta.width||!meta.height||meta.width>960||(meta.pages??1)!==1)return response("invalid_result",400);
   await image.stats();
  }
  const c=await checkedRow(db,job);
  if(!c||deadline-Date.now()<25000||!await advance("write",null,null))return response("unavailable",409);
  // Stage under the job-specific immutable path; only the atomic DB manifest
  // publishes these images. Failed/revoked tasks cannot obstruct the fallback.
  const productionGallery=parseSaleGallery({...parsed.gallery,version:2,jobId:job.id},s.sha256);
  if(!productionGallery||!await storeSaleGalleryFrames(db,c,images,productionGallery))return response("unavailable",409);
  if(!await checkedRow(db,job)||!await advance("save",null,productionGallery))return response("unavailable",409);
  return response("gallery_saved");
 }catch{return response("unavailable",503);}finally{for(const b of images??[])b.fill(0);}
}

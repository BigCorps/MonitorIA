import type {SupabaseClient} from "@supabase/supabase-js";
import {createHash} from "node:crypto";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {authorizeLocalPdvClip} from "@/src/pdv/local-receipt-clip-queue";
import {authorizeHistoricalOfficialClip} from "./official-zone-history";
import {readObject} from "./uploaded-clip-recovery";
import {inspectPdvUploadedVideo} from "./uploaded-video-integrity";
import {extractSaleDisplayFrames} from "./recovered-video-frames";
import {SALE_GALLERY_ROLES,saleGalleryPath,parseSaleGallery,type SaleGallery} from "./sale-display-gallery-production-policy";
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export type SaleGalleryRow={id:string;organization_id:string;camera_id:string;agent_id:string;zone_id:string;branch_code:string;terminal_id:string;sale_id:string;local_module_id:string|null;content_sha256:string;byte_size:number;requested_start_at:string;requested_end_at:string;expires_at:string;display_gallery_retry_at:string};
export const saleGalleryColumns="id,organization_id,camera_id,agent_id,zone_id,branch_code,terminal_id,sale_id,local_module_id,content_sha256,byte_size,requested_start_at,requested_end_at,expires_at,display_gallery_retry_at";
export async function authorizeSaleGalleryClip(db:SupabaseClient,c:SaleGalleryRow){
 if(c.local_module_id)return authorizeLocalPdvClip(db,c.organization_id,{...c,local_module_id:c.local_module_id});
 const [sale,rights,binding]=await Promise.all([
  db.from("pdv_legal_sale_records").select("sale_id").eq("organization_id",c.organization_id).eq("branch_code",c.branch_code).eq("terminal_id",c.terminal_id).eq("sale_id",c.sale_id).maybeSingle(),
  db.from("camera_entitlements").select("monitoring_allowed,plan_code,clip_enabled,capture_ends_at").eq("organization_id",c.organization_id).eq("camera_id",c.camera_id).maybeSingle(),
  authorizeHistoricalOfficialClip(db,c.organization_id,c),
 ]);
 return !sale.error&&!!sale.data&&!rights.error&&rights.data?.monitoring_allowed===true&&rights.data.plan_code==="intensive"&&rights.data.clip_enabled===true&&(!rights.data.capture_ends_at||Date.parse(rights.data.capture_ends_at)>Date.now())&&binding;
}
/** Immutable paths. Version 2 uses a unique server-derived job path: an
 * abandoned worker can never poison a legacy gallery's canonical filenames. */
export async function storeSaleGalleryFrames(db:SupabaseClient,c:SaleGalleryRow,frames:readonly Buffer[],gallery:SaleGallery){
 const base=c.organization_id+"/"+c.camera_id+"/"+c.id;
 if(frames.length!==3||!parseSaleGallery(gallery,c.content_sha256)||frames.some((f,i)=>f.length!==gallery.frames[i]!.byteSize||sha(f)!==gallery.frames[i]!.sha256))return false;
 const store=db.storage.from("pdv-sale-frames");
 for(const [i,bytes] of frames.entries()){
  const path=saleGalleryPath(base,SALE_GALLERY_ROLES[i]!,gallery.version===2?gallery.jobId:undefined);
  const upload=await store.upload(path,bytes,{upsert:false,contentType:"image/jpeg",cacheControl:"3600"});
  if(upload.error){
   const prior=await readObject(db,"pdv-sale-frames",path,81920,"image/jpeg");
   if(!prior||sha(prior)!==gallery.frames[i]!.sha256)return false;
  }
 }
 return true;
}
/** Bounded backfill of original receipt videos. No model invocation, legacy
 * session, analysis mutation, additional video capture or retention extension. */
async function recoverOne(db:SupabaseClient,c:SaleGalleryRow){
 const now=Date.now(),retry=new Date(now+15*60000).toISOString();
 const duration=(Date.parse(c.requested_end_at)-Date.parse(c.requested_start_at))/1000;
 if(![c.id,c.organization_id,c.camera_id,c.agent_id,c.zone_id].every(v=>uuid.test(v))||!Number.isFinite(duration)||duration<1||duration>180||!/^[a-f0-9]{64}$/.test(c.content_sha256)||Date.parse(c.expires_at)<now+180000)return false;
 // The worker can defer only an explicitly enabled scope with a fresh
 // heartbeat, once per immutable clip. Any unavailability uses the old path.
 if(process.env.MONITORIA_2D_GALLERY_ENABLED==="1"){
  try{
   const queued=await db.rpc("enqueue_phase2d_gallery_v1",{p_clip:c.id,p_org:c.organization_id,p_camera:c.camera_id,p_agent:c.agent_id,p_sha:c.content_sha256,p_retry:c.display_gallery_retry_at}).abortSignal(AbortSignal.timeout(2500));
   if(!queued.error&&queued.data===true)return false;
  }catch{/* Normal Vercel recovery is still available. */}
 }
 const lock=await db.from("pdv_sale_clips").update({display_gallery_retry_at:retry})
  .eq("organization_id",c.organization_id).eq("camera_id",c.camera_id).eq("id",c.id).eq("content_sha256",c.content_sha256).eq("status","ready").is("display_gallery",null).eq("display_gallery_retry_at",c.display_gallery_retry_at).lte("display_gallery_retry_at",new Date(now).toISOString()).gt("expires_at",new Date(now+180000).toISOString()).select("id").maybeSingle();
 if(lock.error||!lock.data)return false;
 if(!await authorizeSaleGalleryClip(db,c))return false;
 const base=c.organization_id+"/"+c.camera_id+"/"+c.id;
 const video=await readObject(db,"pdv-sale-clips",base+".mp4",100*1024*1024,"video/mp4");
 if(!video||video.length!==Number(c.byte_size))return false;
 const source=inspectPdvUploadedVideo(video,duration);
 if(!source||source.contentSha256!==c.content_sha256)return false;
 const frames=await extractSaleDisplayFrames(video,source.actualDurationSeconds);
 const gallery={version:1,videoSha256:source.contentSha256,frames:frames.map((f,i)=>({role:SALE_GALLERY_ROLES[i],offsetMs:f.offsetMs,sha256:sha(f.bytes),byteSize:f.bytes.length}))};
 const validatedGallery=parseSaleGallery(gallery,c.content_sha256);
 if(!validatedGallery||!await authorizeSaleGalleryClip(db,c))return false;
 if(!await storeSaleGalleryFrames(db,c,frames.map(f=>f.bytes),validatedGallery))return false;
 const saved=await db.from("pdv_sale_clips").update({display_gallery:gallery})
  .eq("organization_id",c.organization_id).eq("camera_id",c.camera_id).eq("id",c.id).eq("content_sha256",c.content_sha256).eq("status","ready").eq("display_gallery_retry_at",retry).is("display_gallery",null).gt("expires_at",new Date().toISOString()).select("id").maybeSingle();
 return !saved.error&&!!saved.data;
}
export async function recoverSaleGalleries(){
 const db=createAdminClient(),started=Date.now(),now=new Date(started).toISOString();
 const query=()=>db.from("pdv_sale_clips").select(saleGalleryColumns).eq("status","ready").is("display_gallery",null).not("content_sha256","is",null).gte("actual_duration_seconds",1).gt("expires_at",new Date(started+180000).toISOString()).lte("display_gallery_retry_at",now);
 const [newest,oldest]=await Promise.all([query().order("ready_at",{ascending:false}).limit(6),query().order("ready_at",{ascending:true}).limit(4)]);
 if(newest.error||oldest.error)return {status:"unavailable",attempted:0,recovered:0};
 const list=[...(newest.data??[]).slice(0,2),...(oldest.data??[]),...(newest.data??[]).slice(2)] as SaleGalleryRow[];
 const seen=new Set<string>();let attempted=0,recovered=0;
 for(const c of list){
  if(seen.has(c.id))continue;
  if(attempted>=3||Date.now()-started>=50000)break;
  seen.add(c.id);attempted++;
  try{if(await recoverOne(db,c))recovered++;}catch{/* Leave durable backoff and immutable source intact. */}
 }
 return {status:recovered?"recovered":attempted?"deferred":"idle",attempted,recovered};
}

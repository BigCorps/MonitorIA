import {saleGalleryPaths,parseSaleGallery} from "./sale-display-gallery-production-policy";
import type {SupabaseClient} from "@supabase/supabase-js";
import {createAdminClient} from "@/src/lib/supabase/admin";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
/**
 * Small daily batch; keeps private MP4/JPEG retention coupled to the receipt.
 * On failed storage deletion the row stays and next cron retries. No object
 * references from client input. Does not touch standard event clips.
 */
export async function cleanupPdvSaleClips(admin?:SupabaseClient){
 if(process.env.PDV_SALE_CLIPS_ENABLED!=="true")return {status:"off",objects:0,rows:0};
 const db=admin??createAdminClient(),now=new Date().toISOString();
 let objects=0,removed=0;
 try{
  const rows=await db.from("pdv_sale_clips")
    .select("id,organization_id,camera_id,display_gallery,content_sha256").lt("expires_at",now)
    .order("expires_at",{ascending:true}).limit(100);
  if(rows.error||!rows.data)return {status:"unavailable",objects,rows:removed};
  // At most one production gallery job per clip. Include its immutable paths
  // even after a partial upload or fallback. The FK removes the inventory
  // only after the video's regular retention cleanup succeeds.
  const ids=rows.data.map(r=>r.id).filter(v=>uuid.test(v));
  const jobs=ids.length?await db.from("phase2d_gallery_jobs").select("id,clip_id").in("clip_id",ids).limit(100):null;
  if(jobs?.error&&!["42P01","PGRST205"].includes(jobs.error.code))return {status:"unavailable",objects,rows:removed};
  if(jobs?.data?.some(v=>!uuid.test(v.id)||!ids.includes(v.clip_id)))return {status:"unavailable",objects,rows:removed};
  const byClip=new Map((jobs?.data??[]).map(v=>[v.clip_id,v.id]));
  for(const record of rows.data){
   const {id,organization_id:org,camera_id:camera}=record;
   if(!uuid.test(id)||!uuid.test(org)||!uuid.test(camera))continue;
   const base=org+"/"+camera+"/"+id;
   const jobId=byClip.get(id);
   // When a manifest references a published production gallery, require
   // its inventory row before removing the MP4 or the receipt. A temporarily
   // unavailable migration/table must not orphan its private JPEGs.
   const gallery=parseSaleGallery(record.display_gallery,record.content_sha256);
   if(record.display_gallery?.version===2&&(!gallery||gallery.version!==2||gallery.jobId!==jobId))continue;
   const productionPaths=jobId?saleGalleryPaths(base,jobId):[];
   const [video,frame]=await Promise.all([
     db.storage.from("pdv-sale-clips").remove([base+".mp4"]),
     db.storage.from("pdv-sale-frames").remove([base+".jpg",...saleGalleryPaths(base),...productionPaths]),
   ]);
   if(video.error||frame.error)continue;
   objects+=2+saleGalleryPaths(base).length+productionPaths.length;
   const deleted=await db.from("pdv_sale_clips").delete()
     .eq("id",id).eq("organization_id",org).lt("expires_at",now)
     .select("id");
   if(!deleted.error&&deleted.data?.length===1)removed++;
  }
  return {status:"completed",objects,rows:removed};
 }catch{return {status:"unavailable",objects,rows:removed};}
}

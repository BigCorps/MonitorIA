import {saleGalleryPaths} from "./sale-display-gallery-policy";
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
    .select("id,organization_id,camera_id").lt("expires_at",now)
    .order("expires_at",{ascending:true}).limit(100);
  if(rows.error||!rows.data)return {status:"unavailable",objects,rows:removed};
  for(const record of rows.data){
   const {id,organization_id:org,camera_id:camera}=record;
   if(!uuid.test(id)||!uuid.test(org)||!uuid.test(camera))continue;
   const base=org+"/"+camera+"/"+id;
   const [video,frame]=await Promise.all([
     db.storage.from("pdv-sale-clips").remove([base+".mp4"]),
     db.storage.from("pdv-sale-frames").remove([base+".jpg",...saleGalleryPaths(base)]),
   ]);
   if(video.error||frame.error)continue;
   objects+=2+saleGalleryPaths(base).length;
   const deleted=await db.from("pdv_sale_clips").delete()
     .eq("id",id).eq("organization_id",org).lt("expires_at",now)
     .select("id");
   if(!deleted.error&&deleted.data?.length===1)removed++;
  }
  return {status:"completed",objects,rows:removed};
 }catch{return {status:"unavailable",objects,rows:removed};}
}

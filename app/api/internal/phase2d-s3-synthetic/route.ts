import {createAdminClient} from "@/src/lib/supabase/admin";
import {handlePhase2dS3} from "@/src/pdv-legal/phase2d-s3-synthetic-http";
import {PHASE2D_S3_BUCKET,phase2dS3Key} from "@/src/pdv-legal/phase2d-s3-synthetic-contract";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=15;
export async function POST(request:Request){
 try{
  return await handlePhase2dS3(request,process.env,()=>{
   if(new URL(process.env.NEXT_PUBLIC_SUPABASE_URL??"").origin!=="https://xwejfayeackbrilipgrj.supabase.co")throw new Error("wrong_project");
   const bucket=createAdminClient().storage.from(PHASE2D_S3_BUCKET);
   return{
    create:async(run:string,bytes:Buffer)=>{const {error}=await bucket.upload(phase2dS3Key(run),bytes,{contentType:"video/mp4",cacheControl:"0",upsert:false});return !error;},
    remove:async(run:string)=>{const {error}=await bucket.remove([phase2dS3Key(run)]);return !error;},
   };
  });
 }catch{return Response.json({code:"unavailable"},{status:503,headers:{"Cache-Control":"private, no-store"}});}
}

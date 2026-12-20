import {createClient} from "@supabase/supabase-js";
import {handlePhase2dConditional} from "@/src/pdv-legal/phase2d-s3-conditional-http";
import {CONDITIONAL_BUCKET,conditionalSyntheticKey} from "@/src/pdv-legal/phase2d-s3-conditional-contract";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=40;
export async function POST(request:Request){
 try{
  return await handlePhase2dConditional(request,process.env,()=>{
   const url=process.env.NEXT_PUBLIC_SUPABASE_URL??"",key=process.env.SUPABASE_SERVICE_ROLE_KEY;
   if(new URL(url).origin!=="https://xwejfayeackbrilipgrj.supabase.co"||!key)throw Error("wrong_project");
   // Local fetch timeout; do not change the shared admin client or customer flow.
   const bucket=createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:(input,init)=>{
    const timeout=AbortSignal.timeout(3500);
    return fetch(input,{...init,signal:init?.signal?AbortSignal.any([init.signal,timeout]):timeout});
   }}}).storage.from(CONDITIONAL_BUCKET);
   return {
    create:async(run,bytes)=>{const {error}=await bucket.upload(conditionalSyntheticKey(run),bytes,{contentType:"video/mp4",cacheControl:"0",upsert:false});return !error;},
    replaceOwned:async(run,bytes)=>{const {error}=await bucket.update(conditionalSyntheticKey(run),bytes,{contentType:"video/mp4",cacheControl:"0",upsert:false});return !error;},
    removeOwned:async(run)=>{
     const path=conditionalSyntheticKey(run),removed=await bucket.remove([path]);
     if(removed.error)return false;
     const check=await bucket.list(path.slice(0,path.lastIndexOf("/")),{search:"fixture.mp4",limit:2});
     return !check.error&&Array.isArray(check.data)&&check.data.length===0;
    },
   };
  });
 }catch{return Response.json({code:"unavailable"},{status:503,headers:{"Cache-Control":"private, no-store"}});}
}

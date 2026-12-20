import {createClient} from "@supabase/supabase-js";
import {handleProductionGallery} from "@/src/pdv-legal/phase2d-gallery-production";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=50;
export async function POST(request:Request){
 const deadline=AbortSignal.timeout(35000);
 return handleProductionGallery(request,process.env,()=>{
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL??"",key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(new URL(url).href!=="https://xwejfayeackbrilipgrj.supabase.co/"||!key)throw Error("wrong_project");
  return createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:(input,init)=>{
   const signals=[deadline,AbortSignal.timeout(4000),...(init?.signal?[init.signal]:[])];
   return fetch(input,{...init,signal:AbortSignal.any(signals),redirect:"error",cache:"no-store"});
  }}});
 });
}

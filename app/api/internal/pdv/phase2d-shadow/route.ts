import {createClient} from "@supabase/supabase-js";
import {handlePhase2dShadow,type ShadowAuthority} from "@/src/pdv-legal/phase2d-shadow-transport";
import {canonicalPhase2dShadowAuthority} from "@/src/pdv-legal/phase2d-shadow-canonical-authority";
import {signPhase2dShadowGet} from "@/src/pdv-legal/phase2d-shadow-s3";
import {parseSaleGallery} from "@/src/pdv-legal/sale-display-gallery-policy";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=25;

export async function POST(request:Request){
 // No DB client or credential usage before authentication in the handler.
 // No changes to the shared customer admin client, queues or scheduler.
 let authority:ShadowAuthority|undefined;
 const deadline=AbortSignal.timeout(18000);
 function getAuthority(){
  if(authority)return authority;
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL??"",key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(new URL(url).href!=="https://xwejfayeackbrilipgrj.supabase.co/"||!key)throw Error("wrong_project");
  const db=createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false},global:{fetch:(input,init)=>{
   const signals=[deadline,AbortSignal.timeout(2500),...(init?.signal?[init.signal]:[])];
   return fetch(input,{...init,signal:AbortSignal.any(signals),redirect:"error",cache:"no-store"});
  }}});
  authority=canonicalPhase2dShadowAuthority(db);return authority;
 }
 return handlePhase2dShadow(request,process.env,{
  authority:{
   claimAuthorized:(proof,lease)=>getAuthority().claimAuthorized(proof,lease),
   sealDelivery:(proof,grant,until)=>getAuthority().sealDelivery(proof,grant,until),
   completeAuthorized:(completion)=>getAuthority().completeAuthorized(completion),
  },
  signGet:(key,at,ttl,etag)=>{
   if(deadline.aborted)throw Error("deadline");
   return signPhase2dShadowGet({accessKeyId:process.env.MONITORIA_2D_S3_ACCESS_KEY_ID??"",secretAccessKey:process.env.MONITORIA_2D_S3_SECRET_ACCESS_KEY??""},key,at,ttl,etag);
  },
  parseGallery:parseSaleGallery,
 });
}

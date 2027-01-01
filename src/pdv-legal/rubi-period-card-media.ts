import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {periodReviewEnabled} from "./rubi-period-review-service";
import {rubiDailyScope} from "./rubi-daily-review-service";
import type {DailyWindow} from "./rubi-daily-review";
import {periodReviewAnchor,periodPart,periodPartCount,periodReviewKey,readPeriodReview,type PeriodReviewAnchor} from "./rubi-period-review";
import {openRubiAssociationStore} from "./rubi-visit-r2-catalog-store";
import {rubiLivePrincipal} from "./rubi-visit-live-scope";
import {collectPeriodCardMedia} from "./rubi-period-card-lookup";
import {readRubiCheckoutThumbnails} from "./rubi-checkout-thumbnail";

export type PeriodCardMedia=Readonly<{generalPath?:string;checkoutPath?:string;checkoutAssetId?:string}>;
/** The input is exclusively the page of canonical rows returned by the
 * existing organization-scoped RLS search. No request-supplied timestamps.
 * Both opaque same-origin routes independently reauthorize the media. */
export async function loadRubiPeriodCardMedia(principal:string,org:string,rows:readonly DailyWindow[]){
 const c=rubiDailyScope(org);if(!periodReviewEnabled()||!c||!rows.length||rows.length>20)return new Map<string,PeriodCardMedia>();
 const b=c.config.bindings,camera=c.config.scope[0].camera;
 const principalCheck=rubiLivePrincipal(org);
 try{
  if(!await principalCheck(principal,AbortSignal.timeout(5000)))return new Map<string,PeriodCardMedia>();
  const parents=rows.flatMap(row=>{
   const parent=periodReviewAnchor({...row,organization_id:org,site_id:b.siteId,camera_id:camera,session_type:row.session_type??""},b,camera,Date.now(),true);
   return parent?[parent]:[];
  });
  if(!parents.length)return new Map<string,PeriodCardMedia>();
  // Isolate both sources. An unavailable clip must not discard a valid JPEG.
  const signal=AbortSignal.timeout(5000),clipSignal=AbortSignal.timeout(4500);
  const photos=createClient().then(db=>readRubiCheckoutThumbnails(db,
   {org,site:b.siteId,camera:c.config.scope[1].camera},parents,AbortSignal.timeout(2500))).catch(()=>new Map<string,string>());
  let storage:ReturnType<typeof openRubiAssociationStore>=null;
  try{storage=openRubiAssociationStore(c.config.authority,clipSignal);}catch{/* JPEGs remain eligible. */}
  try{
   const preview=async(parent:PeriodReviewAnchor)=>{
    // Reuse just the first signed pair for a thumbnail. Never scan the playlist.
    const anchor=periodPart(parent,periodPartCount(parent)>1?0:undefined);
    if(!anchor||!storage||clipSignal.aborted)return null;
    const obj=await storage.store.read(periodReviewKey(c.scopeDigest,anchor),clipSignal);
    const parsed=obj?readPeriodReview(obj.body,c.scopeDigest,anchor,c.config.authorityPublicKeySpki,Date.now()):null;
    if(!parsed||clipSignal.aborted)return null;
    const root="/api/pdv/rubi-session/"+parent.id+"/"+parsed.revision;
    return {generalPath:root+"/ordinary",checkoutPath:root+"/onii"};
   };
   return await collectPeriodCardMedia<PeriodReviewAnchor,PeriodCardMedia>(parents,signal,async parent=>{
    const pair=await preview(parent).catch(()=>null);
    const checkoutAssetId=(await photos).get(parent.id);
    return checkoutAssetId?{...pair,checkoutAssetId}:pair;
   },async()=>periodReviewEnabled()&&rubiDailyScope(org)?.scopeDigest===c.scopeDigest
    &&!!await principalCheck(principal,AbortSignal.timeout(5000)));
  }finally{storage?.close();}
 }catch{return new Map<string,PeriodCardMedia>();}
}

import "server-only";
import {periodReviewEnabled} from "./rubi-period-review-service";
import {rubiDailyScope} from "./rubi-daily-review-service";
import type {DailyWindow} from "./rubi-daily-review";
import {periodReviewAnchor,periodPart,periodPartCount,periodReviewKey,readPeriodReview} from "./rubi-period-review";
import {openRubiAssociationStore} from "./rubi-visit-r2-catalog-store";
import {rubiLivePrincipal} from "./rubi-visit-live-scope";
import {collectPeriodCardMedia} from "./rubi-period-card-lookup";

export type PeriodCardMedia=Readonly<{generalPath:string;checkoutPath:string}>;
/** The input is exclusively the page of canonical rows returned by the
 * existing organization-scoped RLS search. No client API or request-supplied
 * timestamps. Only read signed association metadata, not media or catalog.
 * The opaque same-origin routes independently reauthorize every byte. */
export async function loadRubiPeriodCardMedia(principal:string,org:string,rows:readonly DailyWindow[]){
 const c=rubiDailyScope(org);if(!periodReviewEnabled()||!c||!rows.length||rows.length>20)return new Map<string,PeriodCardMedia>();
 const b=c.config.bindings,camera=c.config.scope[0].camera;
 const principalCheck=rubiLivePrincipal(org);
 try{
  if(!await principalCheck(principal,AbortSignal.timeout(5000)))return new Map<string,PeriodCardMedia>();
  const signal=AbortSignal.timeout(5000),storage=openRubiAssociationStore(c.config.authority,signal);
  if(!storage)return new Map<string,PeriodCardMedia>();
  try{
   return await collectPeriodCardMedia<DailyWindow,PeriodCardMedia>(rows,signal,async row=>{
    const parent=periodReviewAnchor({...row,organization_id:org,site_id:b.siteId,camera_id:camera,session_type:row.session_type??""},b,camera,Date.now(),true);
    // Reuse just the first signed pair for a thumbnail. Never scan the playlist.
    const anchor=parent&&periodPart(parent,periodPartCount(parent)>1?0:undefined);
    if(!anchor)return null;
    const obj=await storage.store.read(periodReviewKey(c.scopeDigest,anchor),signal);
    const parsed=obj?readPeriodReview(obj.body,c.scopeDigest,anchor,c.config.authorityPublicKeySpki,Date.now()):null;
    if(!parsed||signal.aborted)return null;
    const root="/api/pdv/rubi-session/"+row.id+"/"+parsed.revision;
    return {generalPath:root+"/ordinary",checkoutPath:root+"/onii"};
   },async()=>periodReviewEnabled()&&!!rubiDailyScope(org)
    &&!!await principalCheck(principal,AbortSignal.timeout(5000)));
  }finally{storage.close();}
 }catch{return new Map<string,PeriodCardMedia>();}
}

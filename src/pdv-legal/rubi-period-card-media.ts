import "server-only";
import {periodReviewEnabled} from "./rubi-period-review-service";
import {rubiDailyScope} from "./rubi-daily-review-service";
import type {DailyWindow} from "./rubi-daily-review";
import {periodReviewAnchor,periodReviewKey,readPeriodReview} from "./rubi-period-review";
import {openRubiAssociationStore} from "./rubi-visit-r2-catalog-store";
import {rubiLivePrincipal} from "./rubi-visit-live-scope";

export type PeriodCardMedia=Readonly<{generalPath:string;checkoutPath:string}>;
/** The input is exclusively the page of canonical rows returned by the
 * existing organization-scoped RLS search. No client API or request-supplied
 * timestamps. Only read signed association metadata, not media or catalog.
 * The opaque same-origin routes independently reauthorize every byte. */
export async function loadRubiPeriodCardMedia(principal:string,org:string,rows:readonly DailyWindow[]){
 const results=new Map<string,PeriodCardMedia>();
 const c=rubiDailyScope(org);if(!periodReviewEnabled()||!c||!rows.length||rows.length>20)return results;
 const b=c.config.bindings,camera=c.config.scope[0].camera,signal=AbortSignal.timeout(5000);
 try{
  if(!await rubiLivePrincipal(org)(principal,signal))return results;
  const storage=openRubiAssociationStore(c.config.authority,signal);if(!storage)return results;
  try{
   for(let i=0;i<rows.length&&!signal.aborted;i+=4){
    await Promise.all(rows.slice(i,i+4).map(async row=>{
     try{
      const anchor=periodReviewAnchor({...row,organization_id:org,site_id:b.siteId,camera_id:camera,session_type:row.session_type??""},b,camera);
      if(!anchor)return;
      const obj=await storage.store.read(periodReviewKey(c.scopeDigest,anchor),signal);
      const parsed=obj?readPeriodReview(obj.body,c.scopeDigest,anchor,c.config.authorityPublicKeySpki,Date.now()):null;
      if(!parsed||signal.aborted)return;
      const root="/api/pdv/rubi-session/"+row.id+"/"+parsed.revision;
      results.set(row.id,{generalPath:root+"/ordinary",checkoutPath:root+"/onii"});
     }catch{/* Unavailable association stays a missing thumbnail. */}
    }));
   }
  }finally{storage.close();}
  if(signal.aborted||!await rubiLivePrincipal(org)(principal,signal))return new Map<string,PeriodCardMedia>();
 }catch{return new Map<string,PeriodCardMedia>();}
 return results;
}

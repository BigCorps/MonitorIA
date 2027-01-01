"use server";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {rubiDailyScope} from "./rubi-daily-review-service";
import {getRubiPeriodReviewAnchor} from "./rubi-period-review-service";
import {rubiLivePrincipal,rubiLiveCaptureScope} from "./rubi-visit-live-scope";
import {openRubiAssociationStore} from "./rubi-visit-r2-catalog-store";
import {currentPart,PARTS_PER_PAGE,readPartIndex,type PartCursor,type PartIndex} from "./rubi-period-map";

/** Explicit user action. No scan while rendering the detail and no new media route. */
export async function loadPartIndex(sessionId:string,cursor:PartCursor,page?:number):Promise<PartIndex|null>{
 try{
  if(typeof sessionId!=="string"||sessionId.length!==36||(page!==undefined&&(!Number.isSafeInteger(page)||page<1)))return null;
  const user=await getAuthenticatedUser();if(!user)return null;
  const org=await getCurrentOrganization(user.id);if(!org)return null;
  const c=rubiDailyScope(org.id);if(!c)return null;
  const principal=rubiLivePrincipal(org.id),signal=AbortSignal.timeout(9000);
  if(!await principal(user.id,signal))return null;
  const parent=await getRubiPeriodReviewAnchor(c,sessionId,signal);
  if(!parent||!currentPart(parent,cursor))return null;
  const storage=openRubiAssociationStore(c.config.authority,signal);if(!storage)return null;
  try{
   return await readPartIndex(parent,page??Math.ceil(cursor.number/PARTS_PER_PAGE),c.scopeDigest,c.config.authorityPublicKeySpki,storage.store,signal,async()=>{
    if(signal.aborted||rubiDailyScope(org.id)?.scopeDigest!==c.scopeDigest)return false;
    const [until,access]=await Promise.all([
     principal(user.id,signal),
     rubiLiveCaptureScope(c.config.scope,c.config.bindings,parent.fromMs,signal)
    ]);
    const fresh=await getRubiPeriodReviewAnchor(c,sessionId,signal);
    const now=Date.now();
    return fresh?.revision===parent.revision&&!!until&&until>now&&!!access&&access>now;
   });
  }finally{storage.close();}
 }catch{return null;}
}

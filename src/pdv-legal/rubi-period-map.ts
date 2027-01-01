import {collectPeriodCardMedia} from "./rubi-period-card-lookup";
import {periodPart,periodPartCount,periodReviewKey,readPeriodReview,type PeriodReviewAnchor} from "./rubi-period-review";
import type {CatalogStore} from "./rubi-visit-catalog";

export type PartCursor=Readonly<{number:number;count:number;startMs:number;endMs:number}>;
export type PartIndex=Readonly<{page:number;pages:number;rows:readonly {
 number:number;startMs:number;endMs:number;state:"registered"|"missing"|"unknown"
}[]}>;
export const PARTS_PER_PAGE=20;

// The client can only select a page. Never use its times or part numbers
// to address objects. Detect an outdated screen before querying the store.
export function currentPart(parent:PeriodReviewAnchor,cursor:PartCursor){
 const count=periodPartCount(parent);
 if(!cursor||count<2||count!==cursor.count||!Number.isSafeInteger(cursor.number))return false;
 const current=periodPart(parent,cursor.number-1);
 return !!current&&current.fromMs===cursor.startMs&&current.toMs===cursor.endMs;
}

/** Signed index only. The player always checks authority, catalog and actual
 * access on the normal session route. Never return storage or media references. */
export async function readPartIndex(parent:PeriodReviewAnchor,page:number,
 scopeDigest:string,publicKey:Uint8Array,store:Pick<CatalogStore,"read">,
 signal:AbortSignal,reauthorize:()=>Promise<boolean>,clock=Date.now):Promise<PartIndex|null>{
 const count=periodPartCount(parent),pages=Math.ceil(count/PARTS_PER_PAGE);
 if(signal.aborted||count<2||!Number.isSafeInteger(page)||page<1||page>pages)return null;
 const items=[];
 for(let i=(page-1)*PARTS_PER_PAGE;i<Math.min(count,page*PARTS_PER_PAGE);i++){
  const part=periodPart(parent,i);
  if(!part)return null;
  items.push({id:String(i+1),part});
 }
 const found=await collectPeriodCardMedia(items,signal,async({part})=>{
  const obj=await store.read(periodReviewKey(scopeDigest,part),signal);
  if(obj===null)return "missing" as const;
  return readPeriodReview(obj.body,scopeDigest,part,publicKey,clock())?"registered" as const:"unknown" as const;
 },reauthorize);
 if(!found.size||signal.aborted)return null;
 return {page,pages,rows:items.map(({id,part})=>({number:Number(id),startMs:part.fromMs,
  endMs:part.toMs,state:found.get(id)??"unknown"}))};
}

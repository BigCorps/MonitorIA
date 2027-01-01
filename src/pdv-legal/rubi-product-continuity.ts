import type {ExitTrail} from "./rubi-exit-trail";
import type {StationObservation} from "./rubi-station-evidence";
import type {productReading,ProductSample} from "./rubi-product-review";
import {periodPart,periodPartCount,type PeriodReviewAnchor} from "./rubi-period-review";

// Only time limits leave the authoritative panel lookup. A neighbour can still
// be pending. Opening its normal page will repeat all access and pair checks.
export function reviewSegment(parent:PeriodReviewAnchor,number:number){
 const count=periodPartCount(parent);
 if(count<=1)return undefined;
 const here=periodPart(parent,number-1);
 if(!here)return undefined;
 return {number,count,startMs:here.fromMs,endMs:here.toMs,
  previousStart:periodPart(parent,number-2)?.fromMs,nextEnd:periodPart(parent,number)?.toMs};
}
type Reading=NonNullable<ReturnType<typeof productReading>>;
export type DetailObservation=StationObservation&{product?:ProductSample;trail?:ExitTrail};
export type ReviewSequence={
 fromMs:number;lastMs:number;
 reason:"repeat"|"overlap"|"return"|"unsupported"|"unpaired"|"noApproach"|"approach";
};
// The map is private to one authorized session read. No wire data or frame
// identifiers in the result. No joining different events by clock or quantity.
export function reviewSequences(rows:readonly DetailObservation[],readings:ReadonlyMap<string,Reading[]>,start:number,end:number){
 const seen=new Set<string>(),shared=new Set<string>();
 for(const row of rows){
  for(const r of readings.get(row.eventId)??[]){
   for(const f of [...r.frames.general,...r.frames.checkout]){
    if(seen.has(f.digest))shared.add(f.digest);
    seen.add(f.digest);
   }
  }
 }
 return rows.map((row):DetailObservation&{sequence?:ReviewSequence}=>{
  const batch=readings.get(row.eventId),r=batch?.[0],t=row.trail;
  if(!r||!batch||row.product!==r.sample)return row;
  const {hands,counter,atMs}=r.sample;
  const {general:g,checkout:c}=r.frames;
  const first=Math.min(Date.parse(g[0].at),Date.parse(c[0].at));
  const last=Math.max(Date.parse(g[2].at),Date.parse(c[2].at));
  if(!(start<=first&&last<end))return row;
  const paired=g.filter((f,i)=>f.confidence>=.8&&f.units===hands&&
   c[i].confidence>=.8&&c[i].units===counter&&Math.abs(Date.parse(f.at)-Date.parse(c[i].at))<=4);
  const repeated=batch.some(b=>[...b.frames.general,...b.frames.checkout].some(f=>shared.has(f.digest)));
  const overlap=rows.some(o=>o.eventId!==row.eventId&&
   Date.parse(o.startedAt)<=Math.max(last,t?.lastMs??last)&&Math.min(first,t?.fromMs??first)<=Date.parse(o.endedAt));
  const reason:ReviewSequence["reason"]=repeated?"repeat":overlap?"overlap":
   row.stationWindow?.kind==="return"?"return":
   hands===null||counter===null?"unsupported":paired.length<2?"unpaired":
   t&&t.handsAtMs===atMs&&t.fromMs<=atMs&&atMs<t.doorFromMs&&t.doorFromMs<=t.lastMs&&
    start<=t.fromMs&&t.lastMs<end?"approach":"noApproach";
  const sequence:ReviewSequence={reason,
   fromMs:reason==="approach"?Math.min(first,t!.fromMs):first,
   lastMs:reason==="approach"?Math.max(last,t!.lastMs):last};
  return {...row,sequence};
 });
}

export function adjacentReview(segment:ReturnType<typeof reviewSegment>,span?:ReviewSequence){
 if(!segment||!span||span.reason==="repeat"||span.reason==="overlap")return null;
 const {startMs,endMs,previousStart,nextEnd,number}=segment;
 const {fromMs,lastMs}=span;
 if(!(fromMs<=lastMs&&fromMs<endMs&&startMs<=lastMs))return null;
 // Half-open intervals. A sample on the cut belongs only to the later part.
 if(previousStart!==undefined&&previousStart<=fromMs&&fromMs<startMs&&lastMs<endMs)return number-1;
 if(nextEnd!==undefined&&startMs<=fromMs&&endMs<=lastMs&&lastMs<nextEnd)return number+1;
 return null;
}

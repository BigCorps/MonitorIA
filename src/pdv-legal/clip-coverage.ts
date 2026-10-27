export type ClipInterval=Readonly<{assetId:string;startedAt:string;endedAt:string;timingVerified:boolean}>;
const epoch=(s:string)=>/(?:Z|[+-]\d{2}:\d{2})$/i.test(s)?Date.parse(s):NaN;
/** Requested clip intervals are an upper bound, never proof of captured footage. */
export function assessClipCoverage(startedAt:string,endedAt:string,clips:readonly ClipInterval[]){
  const start=epoch(startedAt),end=epoch(endedAt);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||clips.length>200)return {status:"inconclusive" as const,reason:"invalid",gaps:[] as {from:string;to:string}[]};
  const intervals=clips.map(c=>({from:epoch(c.startedAt),to:epoch(c.endedAt)}));
  if(intervals.some(c=>!Number.isFinite(c.from)||!Number.isFinite(c.to)||c.to<=c.from))return {status:"inconclusive" as const,reason:"invalid",gaps:[] as {from:string;to:string}[]};
  let until=start;
  const gaps:{from:string;to:string}[]=[];
  for(const c of intervals.sort((a,b)=>a.from-b.from)){
    if(c.to<=start||c.from>=end)continue;
    if(c.from>until)gaps.push({from:new Date(until).toISOString(),to:new Date(Math.min(c.from,end)).toISOString()});
    until=Math.max(until,Math.min(c.to,end));
  }
  if(until<end)gaps.push({from:new Date(until).toISOString(),to:new Date(end).toISOString()});
  return {status:"inconclusive" as const,reason:gaps.length?"clip_gap":clips.some(c=>!c.timingVerified)?"timing_unverified":"pixels_not_verified",gaps};
}

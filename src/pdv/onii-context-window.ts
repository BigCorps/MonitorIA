/** Bounded, estimated context around an Onii export timestamp, never a
 * measurement of visit or payment boundaries. No new capture is requested. */
export const ONII_CONTEXT_MAX_CANDIDATES=16;
export function oniiContextWindow(receivedAt:string){
 const at=Date.parse(receivedAt);
 if(!Number.isFinite(at)||Math.abs(at)>8.64e15-130000)return null;
 return {start:new Date(at-130000).toISOString(),end:new Date(at+120000).toISOString()};
}
type Interval=Readonly<{startedAt:string;endedAt:string}>;
type Candidate=Readonly<Interval&{assetId:string}>;
export function selectOniiContextClips(candidates:readonly Candidate[],window:Interval,fiscal:readonly Interval[]){
 const start=Date.parse(window.startedAt),end=Date.parse(window.endedAt);
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||candidates.length>ONII_CONTEXT_MAX_CANDIDATES)return [];
 const covered=fiscal.map(p=>({lo:Date.parse(p.startedAt),hi:Date.parse(p.endedAt)})).filter(p=>Number.isFinite(p.lo)&&Number.isFinite(p.hi)&&p.hi>p.lo);
 const lastFiscalEnd=covered.length?Math.max(...covered.map(p=>p.hi)):start;
 const seen=new Set<string>();
 return candidates.filter(c=>{
  const lo=Date.parse(c.startedAt),hi=Date.parse(c.endedAt);
  if(!c.assetId||!Number.isFinite(lo)||!Number.isFinite(hi)||hi<=lo||hi<=start||lo>=end||seen.has(c.assetId))return false;
  if(covered.some(p=>p.lo<=lo&&p.hi>=hi))return false;
  seen.add(c.assetId);return true;
 }).sort((a,b)=>Number(Date.parse(b.endedAt)>lastFiscalEnd)-Number(Date.parse(a.endedAt)>lastFiscalEnd)||Date.parse(a.startedAt)-Date.parse(b.startedAt)||a.assetId.localeCompare(b.assetId))
   .slice(0,4).sort((a,b)=>Date.parse(a.startedAt)-Date.parse(b.startedAt)||a.assetId.localeCompare(b.assetId)).map(c=>({...c,contextOnly:true as const}));
}

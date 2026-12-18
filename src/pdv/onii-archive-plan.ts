/** Estimated receipt window only. An Onii timestamp is an export anchor, not
 * a measured opening/payment instant. Do not publish a dedicated clip from
 * a window containing another reported transaction (even non-paid ones). */
export function planOniiArchiveWindows(receipts:readonly {sale_id:string;sale_received_at:string}[],
 facts:readonly {sale_id:string;fact:unknown}[],grant:{start:string;end:string;visibleFrom:string|null}){
 const start=Math.max(Date.parse(grant.start),Date.parse(grant.visibleFrom??grant.start)),end=Date.parse(grant.end);
 if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return [];
 const anchors=facts.map(f=>({id:f.sale_id,at:Date.parse(String((f.fact as {sourceTransactionAt?:unknown}|null)?.sourceTransactionAt??"")),paid:(f.fact as {status?:unknown}|null)?.status==="Sucesso"}));
 if(anchors.some(a=>!Number.isFinite(a.at))||new Set(anchors.map(a=>a.id)).size!==anchors.length)return [];
 return receipts.flatMap(r=>{
  const at=Date.parse(r.sale_received_at),from=at-130000,to=at+10000;
  if(!Number.isFinite(at)||from<start||to>end||!anchors.some(a=>a.id===r.sale_id&&a.at===at&&a.paid)||
    anchors.some(a=>a.id!==r.sale_id&&a.at>=from&&a.at<=to))return [];
  return [{saleId:r.sale_id,start:new Date(from).toISOString(),end:new Date(to).toISOString()}];
 }).sort((a,b)=>a.start.localeCompare(b.start));
}

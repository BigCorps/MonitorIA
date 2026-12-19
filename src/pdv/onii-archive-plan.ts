export const ONII_SHARED_CONTEXT_CODE="onii_shared_window";
export const ONII_SHARED_CONTEXT_SUMMARY="A gravação inclui transações próximas no mesmo caixa. A quantidade desta venda não pode ser atribuída automaticamente com segurança; confira o vídeo do horário informado.";
/** Estimated receipt window only. An Onii timestamp is an export anchor, not
 * a measured opening/payment instant. Preserve ambiguous daily windows as
 * recorded context, never as automatically attributed fiscal evidence.
 * The legacy one-day recovery remains unchanged. */
export function planOniiArchiveWindows(receipts:readonly {sale_id:string;sale_received_at:string}[],
 facts:readonly {sale_id:string;fact:unknown}[],grant:{start:string;end:string;visibleFrom:string|null},options:{allowSharedContext?:boolean}={}){
 const start=Math.max(Date.parse(grant.start),Date.parse(grant.visibleFrom??grant.start)),end=Date.parse(grant.end);
 if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return [];
 const anchors=facts.map(f=>({id:f.sale_id,at:Date.parse(String((f.fact as {sourceTransactionAt?:unknown}|null)?.sourceTransactionAt??"")),paid:(f.fact as {status?:unknown}|null)?.status==="Sucesso"}));
 if(anchors.some(a=>!Number.isFinite(a.at))||new Set(anchors.map(a=>a.id)).size!==anchors.length)return [];
 const sorted=anchors.slice().sort((a,b)=>a.at-b.at);
 const byId=new Map(sorted.map((a,i)=>[a.id,i]));
 return receipts.flatMap(r=>{
  const at=Date.parse(r.sale_received_at),from=at-130000,to=at+10000;
  const index=byId.get(r.sale_id);
  if(!Number.isFinite(at)||from<start||to>end||index===undefined||sorted[index].at!==at||!sorted[index].paid)return [];
  const shared=(index>0&&sorted[index-1].at>=from)||(index+1<sorted.length&&sorted[index+1].at<=to);
  if(shared&&!options.allowSharedContext)return [];
  return [{saleId:r.sale_id,start:new Date(from).toISOString(),end:new Date(to).toISOString(),...(shared?{contextOnly:true as const}:{})}];
 }).sort((a,b)=>a.start.localeCompare(b.start));
}

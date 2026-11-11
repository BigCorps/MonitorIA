import type {PdvMonitoringSale} from "./monitoring-sales";

export type SaleVisualSequence = Readonly<{
  sessionId:string; cameraId:string; branchId:string; terminalId:string;
  zoneId:string; startedAt:string; endedAt:string;
}>;
export type SaleVisualLink = Readonly<{sessionId:string; shared:boolean}>;
const epoch=(value:string|null|undefined):number=>{
  if(!value||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value))return NaN;
  return Date.parse(value);
};
export function pdvSaleWindow(sale:Pick<PdvMonitoringSale,"openedAt"|"receivedAt">){
  const paid=epoch(sale.receivedAt),opened=sale.openedAt?epoch(sale.openedAt):paid-120000;
  if(!Number.isFinite(opened)||!Number.isFinite(paid)||opened>paid||paid-opened>20*60000)return null;
  return {start:opened-60000,end:paid+90000,paid,opened};
}
/**
 * Display-only evidence links. The camera, branch, POS terminal and physical
 * zone must ALL agree. Neither timestamps nor visual tracks certify products.
 * A sequence may cover multiple sales: report shared rather than falsely unique.
 */
export function associatePdvSaleVisuals(
  sales:readonly PdvMonitoringSale[],sequences:readonly SaleVisualSequence[],maxPerSale=3,
):Map<string,readonly SaleVisualLink[]>{
  const matches=new Map<string,{sessionId:string;score:number}[]>();
  const saleCount=new Map<string,number>();
  for(const sale of sales){
    const window=pdvSaleWindow(sale);
    if(!window||!sale.zoneId)continue;
    const candidates:{sessionId:string;score:number}[]=[];
    for(const sequence of sequences){
      if(sequence.cameraId!==sale.cameraId||
        sequence.branchId!==sale.branchCode||
        sequence.terminalId.toUpperCase()!==sale.terminalId.toUpperCase()||
        sequence.zoneId!==sale.zoneId)continue;
      const start=epoch(sequence.startedAt),end=epoch(sequence.endedAt);
      if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end||
        end<window.start||start>window.end)continue;
      const overlap=Math.max(0,Math.min(end,window.paid)-Math.max(start,window.opened));
      const distance=Math.abs((start+end)/2-(window.opened+window.paid)/2);
      const score=overlap*10-distance;
      candidates.push({sessionId:sequence.sessionId,score});
      saleCount.set(sequence.sessionId,(saleCount.get(sequence.sessionId)??0)+1);
    }
    matches.set(sale.key,candidates.sort((a,b)=>b.score-a.score||a.sessionId.localeCompare(b.sessionId)));
  }
  const result=new Map<string,readonly SaleVisualLink[]>();
  for(const [saleKey,candidates] of matches){
    result.set(saleKey,candidates.slice(0,Math.max(1,Math.min(maxPerSale,6))).map(candidate=>({
      sessionId:candidate.sessionId,shared:(saleCount.get(candidate.sessionId)??0)>1,
    })));
  }
  return result;
}

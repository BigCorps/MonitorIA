import type { PdvMonitoringSale } from "./monitoring-sales";

export type PdvMonitoringEvent = Readonly<{
  id:string; cameraId:string; startedAt:string; endedAt:string;
}>;
export type PdvSaleLink = Readonly<{
  eventId:string; saleKey:string; status:"time_window_only";
}>;
const SECOND=1000;
const MAX_SALE_DURATION=20*60*SECOND;
const TOLERANCE_BEFORE=60*SECOND;
const TOLERANCE_AFTER=90*SECOND;

/**
 * Não associar nenhuma venda sem calibração de relógios documentada.
 * Só vincula quando, na MESMA câmera, existe correspondência única em ambos
 * os sentidos (uma venda para um acontecimento e vice-versa).
 * A correspondência permanece uma hipótese temporal, não prova visual.
 */
export function matchPdvSalesByTime(
  events:readonly PdvMonitoringEvent[],sales:readonly PdvMonitoringSale[],
  clockCalibrated:boolean,
):PdvSaleLink[] {
  if(!clockCalibrated)return [];
  const candidates:{eventId:string;saleKey:string}[]=[];
  for(const sale of sales){
    const received=Date.parse(sale.receivedAt);
    const opened=Date.parse(sale.openedAt??"");
    if(!Number.isFinite(received)||!Number.isFinite(opened)||
       opened>received || received-opened>MAX_SALE_DURATION)continue;
    for(const event of events){
      if(event.cameraId!==sale.cameraId)continue;
      const start=Date.parse(event.startedAt),end=Date.parse(event.endedAt);
      if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)continue;
      // Pode haver espera entre o início do atendimento e o fechamento.
      if(end>=opened-TOLERANCE_BEFORE && start<=received+TOLERANCE_AFTER)
        candidates.push({eventId:event.id,saleKey:sale.key});
    }
  }
  const byEvent=new Map<string,number>(),bySale=new Map<string,number>();
  for(const c of candidates){
    byEvent.set(c.eventId,(byEvent.get(c.eventId)??0)+1);
    bySale.set(c.saleKey,(bySale.get(c.saleKey)??0)+1);
  }
  return candidates.filter(c=>byEvent.get(c.eventId)===1&&bySale.get(c.saleKey)===1)
    .map(c=>({...c,status:"time_window_only" as const}));
}

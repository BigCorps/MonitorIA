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
const epoch=(value:string|null):number =>
  value && /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value) : NaN;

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
  // A single physical camera may observe two different cash registers.
  // A camera-only event cannot be attributed to either register, even if the
  // clocks have been calibrated and only one sale is visible in this window.
  const sharedCameras=new Set(sales.filter(sale=>(sale.cameraTerminalCount??1)>1).map(sale=>sale.cameraId));
  // Sem tempo confiável, não é possível excluir que uma venda ou evento da
  // mesma câmera seja outro candidato à associação aparentemente única.
  const uncertainCameras=new Set<string>();
  for(const sale of sales){
    if(!Number.isFinite(epoch(sale.openedAt)) || !Number.isFinite(epoch(sale.receivedAt)))
      uncertainCameras.add(sale.cameraId);
  }
  for(const event of events){
    if(!Number.isFinite(epoch(event.startedAt)) || !Number.isFinite(epoch(event.endedAt)))
      uncertainCameras.add(event.cameraId);
  }
  for(const sale of sales){
    if(uncertainCameras.has(sale.cameraId)||sharedCameras.has(sale.cameraId))continue;
    const received=epoch(sale.receivedAt);
    const opened=epoch(sale.openedAt);
    if(!Number.isFinite(received)||!Number.isFinite(opened)||
       opened>received || received-opened>MAX_SALE_DURATION)continue;
    for(const event of events){
      if(event.cameraId!==sale.cameraId)continue;
      const start=epoch(event.startedAt),end=epoch(event.endedAt);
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

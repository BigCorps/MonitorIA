import type { PdvMonitoringSale } from "./monitoring-sales";

export type PdvTimelineItem = Readonly<{
  kind:"sale"|"event";
  key:string;
  when:string;
  sale?:PdvMonitoringSale;
  eventIndex?:number;
}>;

/**
 * Vendas e acontecimentos aparecem na mesma cronologia, sem inferir que uma
 * pessoa comprou produtos específicos. A associação final exige validação de
 * horário, fluxo e evidência visual; nunca afirmar fraude ou diferença aqui.
 */
export function orderPdvMonitoringTimeline<T extends Readonly<{
  id:string;cameraId:string;startedAt:string;
}>>(events:readonly T[],sales:readonly PdvMonitoringSale[]):PdvTimelineItem[] {
  const items:PdvTimelineItem[] = [
    ...events.map((event,index)=>({
      kind:"event" as const,key:event.id,eventIndex:index,when:event.startedAt,
    })),
    ...sales.map(sale=>({
      kind:"sale" as const,key:sale.key,sale,when:sale.receivedAt,
    })),
  ];
  return items.sort((a,b)=>Date.parse(b.when)-Date.parse(a.when) || a.key.localeCompare(b.key));
}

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

/** Presentation only: consecutive identical low-confidence changes can share
 * an expandable card, never crossing a sale, another camera or a 10 min gap.
 * All original items and their links remain available on the same page. */
export function groupRepeatedVisualChanges<T extends {when:string}>(items:readonly T[],groupKey:(item:T)=>string|null):T[][]{
 const groups:T[][]=[];
 for(const item of items){
  const last=groups.at(-1),previous=last?.at(-1),key=groupKey(item);
  const gap=previous?Date.parse(previous.when)-Date.parse(item.when):NaN;
  if(last&&previous&&key&&key===groupKey(previous)&&gap>=0&&gap<=10*60000&&Date.parse(last[0]!.when)-Date.parse(item.when)<=10*60000&&last.length<20)last.push(item);
  else groups.push([item]);
 }
 return groups;
}

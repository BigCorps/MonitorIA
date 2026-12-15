import Link from "next/link";
import type { SearchEventRow } from "@/src/lib/event-search-data";
import type { TimelineSearchRow } from "@/src/lib/event-timeline-data";
import { eventTypeLabel } from "@/src/lib/event-labels";
import {
  formatMonitoringDateTime,
  formatMonitoringDuration,
} from "@/src/lib/monitoring-display";
import { EventThumbnailImage } from "./event-thumbnail";
import type {PdvMediaGeometry} from "@/src/pdv-legal/media-geometry";
import styles from "./events.module.css";
import type { PdvMonitoringSale } from "@/src/pdv-legal/monitoring-sales";
import { orderPdvMonitoringTimeline, groupRepeatedVisualChanges, type PdvTimelineItem } from "@/src/pdv-legal/monitoring-timeline";
import { matchPdvSalesByTime } from "@/src/pdv-legal/monitoring-match";
import { fiscalSaleEventDisplay } from "@/src/pdv-legal/fiscal-event-display";
import {pdvSaleFrameHref,type PdvSaleVisualInfo} from "@/src/pdv-legal/sale-visual-evidence";
import {fiscalQuantityLabel} from "@/src/pdv-legal/fiscal-quantity";
import {saleCustomerPresentation} from "@/src/pdv-legal/sale-customer-presentation";
import {SaleStatusIndicator} from "./sale-status-indicator";
import {PdvSaleThumbnail} from "./pdv-sale-thumbnail";
import {CHECKOUT_NO_RECEIPT_TITLE,CHECKOUT_NO_RECEIPT_SUMMARY} from "@/src/pdv-legal/checkout-activity-policy";
import {marketEventPresentation} from "@/src/lib/market-event-presentation";

type Row = SearchEventRow | TimelineSearchRow;
type Props = {
  rows: Row[];
  timezone?: string;
  emptyMessage?: string;
  detailParams?: Record<string, string>;
  pdvSales?: readonly PdvMonitoringSale[];
  pdvClockCalibrated?: boolean;
  pdvVisual?:ReadonlyMap<string,PdvSaleVisualInfo>;
  mediaGeometry?:Readonly<Record<string,PdvMediaGeometry>>;
  integratedLayout?:boolean;
  checkoutActivityIds?:ReadonlySet<string>;
};

function detailHref(eventId: string, detailParams: Record<string, string> | undefined) {
  const query = new URLSearchParams(detailParams);
  const suffix = query.toString();
  return `/dashboard/events/${eventId}${suffix ? `?${suffix}` : ""}`;
}

function countLabel(count: number, singular: string, plural: string) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function isProcessing(row: Row): row is TimelineSearchRow {
  return "rowKind" in row && row.rowKind === "analysis";
}

function CardContents({ event, timezone, sale, mediaGeometry, checkoutActivity=false }: {
  event: Row; timezone: string; sale?: PdvMonitoringSale; mediaGeometry?:PdvMediaGeometry; checkoutActivity?:boolean;
}) {
  const processing = isProcessing(event);
  const unverifiedVisual = !processing && event.requiresReview && event.confidence<=0 && !event.humanVerdict;
  const visualChangeOnly=unverifiedVisual&&event.eventType==="scene_change";
  const activity=checkoutActivity&&!processing&&!unverifiedVisual&&!sale;
  const market=marketEventPresentation(event,{processing,checkoutActivity,linkedSale:Boolean(sale)});
  return (
    <>
      <div className={styles.thumbnail}>
        {event.thumbnailAssetId ? (
          <EventThumbnailImage assetId={event.thumbnailAssetId} mediaGeometry={mediaGeometry} />
        ) : (
          <img className={styles.fallbackLogo} src="/favicon.svg" alt="" />
        )}
        {processing ? (
          <span data-kind="processing">
            {event.processingStatus === "failed_terminal"
              ? "Atenção"
              : event.processingStatus === "failed" || event.processingStatus === "retry"
                ? "Retomando…"
                : "Analisando…"}
          </span>
        ) : event.requiresReview && !event.humanVerdict ? (
          <span data-kind="review">{visualChangeOnly?"Inconclusivo":"Revisar"}</span>
        ) : event.humanVerdict === "irrelevant" ? (
          <span data-kind="irrelevant">Irrelevante</span>
        ) : null}
      </div>

      <div className={styles.cardBody}>
        <div className={styles.cardHeading}>
          <div>
            <span>{event.siteName} · {event.cameraName}</span>
            <h2>{activity?CHECKOUT_NO_RECEIPT_TITLE:visualChangeOnly?"Alteração visual sem identificação":unverifiedVisual?"Movimento visual inconclusivo · revisão necessária":market?.title??event.headline}</h2>
          </div>
          <time>{formatMonitoringDateTime(event.startedAt, timezone)}</time>
        </div>

        {market?<p className={styles.marketStatusLine}>{market.status}</p>:null}
        <p>{visualChangeOnly?"A câmera registrou uma alteração entre imagens, mas não identificou com segurança o que aconteceu. Não é um alerta de perda ou venda não registrada.":unverifiedVisual?"A análise da câmera não conseguiu comprovar essa movimentação. Abra o registro para revisar as evidências antes de classificá-la como acontecimento confirmado.":event.summary}</p>

        {market?<p>{market.note}</p>:null}
        {activity?<p>{CHECKOUT_NO_RECEIPT_SUMMARY}</p>:null}
        {sale ? (
          <p><strong>Venda registrada para este horário:</strong>{" "}
            {fiscalQuantityLabel(sale.fiscalDetails)??countLabel(sale.registeredUnits,"unidade no caixa","unidades no caixa")}
            {sale.hasItemCancellation
              ? ` · ${countLabel(sale.cancelledUnits,"unidade cancelada","unidades canceladas")}`
              : ""}
            . Associação por horário; a conferência das imagens ainda precisa ser validada.</p>
        ) : null}
        <div className={styles.meta}>
          {processing ? (
            <>
              <span data-state="processing">
                {event.processingStatus === "failed_terminal"
                  ? "Evidência preservada"
                  : "IA em processamento"}
              </span>
              <span>◷ {formatMonitoringDuration(event.durationSeconds)}</span>
              {event.processingStatus === "failed" || event.processingStatus === "retry" ? (
                <span data-state="pending">Recuperação automática ativa</span>
              ) : null}
              {event.processingStatus === "failed_terminal" ? (
                <span data-state="pending">Atenção técnica necessária</span>
              ) : null}
            </>
          ) : (
            <>
              {unverifiedVisual?<span data-state="pending">Ocorrência não comprovada</span>:<span>{eventTypeLabel(event.eventType)}</span>}
              <span>◎ {countLabel(event.peopleCount, "pessoa", "pessoas")}</span>
              <span>◇ {countLabel(event.vehicleCount, "veículo", "veículos")}</span>
              {event.probableCustomerCount > 0 ? (
                <span>≈ {countLabel(event.probableCustomerCount, "cliente provável", "clientes prováveis")}</span>
              ) : null}
              <span>◷ {formatMonitoringDuration(event.durationSeconds)}</span>
              {event.requiresReview && !event.humanVerdict ? (
                <span data-state="pending">Revisão recomendada</span>
              ) : null}
              {event.humanVerdict === "irrelevant" ? (
                <span data-state="irrelevant">Marcado como irrelevante</span>
              ) : null}
            </>
          )}
        </div>
      </div>
    </>
  );
}


function SaleCard({sale,timezone,visual,detailParams}:{sale:PdvMonitoringSale;timezone:string;visual?:PdvSaleVisualInfo;detailParams?:Record<string,string>}) {
  const event=fiscalSaleEventDisplay(sale);
  const presentation=saleCustomerPresentation(sale,visual);
  const params=new URLSearchParams(detailParams);params.set("key",sale.key);params.set("at",sale.receivedAt);
  const href="/dashboard/events/pdv-sale?"+params.toString();
  return (
    <Link href={href} prefetch={false} className={styles.card}
      aria-label={`Ver detalhes da venda no PDV de ${formatMonitoringDateTime(sale.receivedAt,timezone)}`}
      data-source="pdv-legal" data-sale-state={presentation.state}>
      <PdvSaleThumbnail src={visual?.image?pdvSaleFrameHref(visual.image):null} mediaGeometry={visual?.mediaGeometry} videoReady={visual?.videoStatus==="ready"}/>
      <div className={styles.cardBody}>
        <div className={styles.cardHeading}>
          <div>
            <span>{sale.cameraName} · {sale.zoneName||`Caixa ${sale.terminalId}`} · Filial {sale.branchCode}</span>
            <h2>{event.kind!=="cancelled"&&event.kind!=="reversed"&&presentation.state!=="processing"&&visual?.comparison?.status==="possible_difference"?visual.comparison.title:event.headline}</h2>
          </div>
          <time dateTime={sale.receivedAt}>{formatMonitoringDateTime(sale.receivedAt,timezone)}</time>
        </div>
        <p className={styles.saleStatusLine}><SaleStatusIndicator state={presentation.state} title={presentation.title}/> · <strong>Vendidos: {sale.hasPaymentRecord===true&&!sale.isReversed?fiscalQuantityLabel(sale.fiscalDetails)??presentation.sold??"—":presentation.sold??"—"}</strong> · <strong>Encontrados: {presentation.found??"—"}</strong>{sale.hasItemCancellation?<> · Cancelados: {fiscalQuantityLabel(sale.fiscalDetails,true)??sale.cancelledUnits}</>:null}</p>
        <p>{presentation.summary}</p>
        <div className={styles.meta}>
          <span data-state={event.kind==="reversed"?"irrelevant":"processing"}>{event.status}</span>
          {visual?.analysisMode?<span>{visual.analysisMode==="shared"?"Análise dos dois balcões":"Análise do balcão individual"}</span>:null}
          {sale.totalAmount!==null&&Number.isFinite(sale.totalAmount)?(
            <span>{new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(sale.totalAmount)}</span>
          ):null}
          {sale.hasItemCancellation?(
            <span>{countLabel(sale.cancelledUnits,"unidade cancelada","unidades canceladas")} no caixa</span>
          ):null}
          <span data-state={visual?.image?"processing":"pending"}>
            {visual?.image?"Imagens da câmera disponíveis":visual?.videoStatus==="ready"?"Vídeo recebido · preparando imagens":"Aguardando imagens da câmera"}
          </span>
          {visual?.videoStatus==="ready"?<span>Vídeo da venda disponível</span>:
            visual?.videoStatus==="incomplete"?<span data-state="pending">Vídeo incompleto</span>:
            <span data-state="pending">Vídeo sendo preparado</span>}
        </div>
      </div>
    </Link>
  );
}

export function EventList({
  rows,
  timezone = "America/Sao_Paulo",
  emptyMessage = "Nenhum acontecimento encontrado com esses filtros.",
  detailParams,
  pdvSales = [],
  mediaGeometry = {},
  integratedLayout = false,
  checkoutActivityIds = new Set<string>(),
  pdvClockCalibrated = false,
  pdvVisual = new Map<string,PdvSaleVisualInfo>(),
}: Props) {
  const links=matchPdvSalesByTime(rows.map(event=>({
    id:event.id,cameraId:event.cameraId,startedAt:event.startedAt,
    endedAt:event.endedAt,
  })),pdvSales,pdvClockCalibrated);
  const saleMap=new Map(pdvSales.map(s=>[s.key,s]));
  const matchedByEvent=new Map(links.map(link=>[link.eventId,saleMap.get(link.saleKey)!]));
  // Fiscal sales are first-class, uniquely keyed timeline records even when
  // a camera occurrence has only a tentative time-window annotation.
  const awaitingSales=pdvSales;
  if (!rows.length && !pdvSales.length) {
    return (
      <section className={styles.empty}>
        <span>SEM RESULTADOS</span>
        <h2>Nada encontrado</h2>
        <p>{emptyMessage}</p>
      </section>
    );
  }

  const items:PdvTimelineItem[]=awaitingSales.length?orderPdvMonitoringTimeline(rows,awaitingSales):rows.map((event,index)=>({kind:"event",key:event.id,when:event.startedAt,eventIndex:index}));
  const pdvCameras=new Set(pdvSales.map(s=>s.cameraId));
  const groups=groupRepeatedVisualChanges(items,item=>{
    if(item.kind!=="event"||item.eventIndex===undefined)return null;
    const event=rows[item.eventIndex];
    if(!event||isProcessing(event)||!pdvCameras.has(event.cameraId)||!event.requiresReview||event.humanVerdict||event.confidence!==0||event.eventType!=="scene_change")return null;
    return JSON.stringify([event.cameraId,event.summary]);
  });
  const eventCardClass=integratedLayout?`${styles.card} ${styles.integratedCard}`:styles.card;
  const renderItem=(item:PdvTimelineItem)=>{
    if(item.kind==="sale"&&item.sale)return <SaleCard key={`pdv-${item.key}`} sale={item.sale} timezone={timezone} visual={pdvVisual.get(item.sale.key)} detailParams={detailParams}/>;
    const event=rows[item.eventIndex!];
    return isProcessing(event)?(
      <article key={`analysis-${event.analysisJobId}`} className={eventCardClass}>
        <CardContents event={event} timezone={timezone} sale={matchedByEvent.get(event.id)} mediaGeometry={mediaGeometry[event.cameraId]} />
      </article>
    ):(
      <Link key={event.id} href={detailHref(event.id,detailParams)} prefetch={false} className={eventCardClass} data-market-review={marketEventPresentation(event,{checkoutActivity:checkoutActivityIds.has(event.id)})?"visual":undefined}>
        <CardContents event={event} timezone={timezone} mediaGeometry={mediaGeometry[event.cameraId]} checkoutActivity={checkoutActivityIds.has(event.id)} />
      </Link>
    );
  };
  return <div className={styles.list}>
    {groups.map(group=>group.length===1?renderItem(group[0]!):(
      <details key={`visual-group-${group[0]!.key}`} style={{border:"1px solid #dae1e5",borderRadius:12,padding:14}}>
        <summary style={{cursor:"pointer",fontWeight:600}}>
          {group.length} alterações visuais sem identificação · {rows[group[0]!.eventIndex!].cameraName}
        </summary>
        <p style={{fontSize:13,margin:"8px 0"}}>{formatMonitoringDateTime(group.at(-1)!.when,timezone)} até {formatMonitoringDateTime(group[0]!.when,timezone)}. Registros repetidos sem confirmação de ocorrência. Expanda para consultar todas as evidências.</p>
        <div className={styles.list}>{group.map(renderItem)}</div>
      </details>
    ))}
  </div>;
}

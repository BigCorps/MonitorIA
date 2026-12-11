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
import {PdvSaleThumbnail} from "./pdv-sale-thumbnail";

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

function CardContents({ event, timezone, sale, mediaGeometry }: {
  event: Row; timezone: string; sale?: PdvMonitoringSale; mediaGeometry?:PdvMediaGeometry;
}) {
  const processing = isProcessing(event);
  const unverifiedVisual = !processing && event.requiresReview && event.confidence<=0 && !event.humanVerdict;
  const visualChangeOnly=unverifiedVisual&&event.eventType==="scene_change";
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
            <h2>{visualChangeOnly?"Alteração visual sem identificação":unverifiedVisual?"Movimento visual inconclusivo · revisão necessária":event.headline}</h2>
          </div>
          <time>{formatMonitoringDateTime(event.startedAt, timezone)}</time>
        </div>

        <p>{visualChangeOnly?"A câmera registrou uma alteração entre imagens, mas não identificou com segurança o que aconteceu. Não é um alerta de perda ou venda não registrada.":unverifiedVisual?"A análise da câmera não conseguiu comprovar essa movimentação. Abra o registro para revisar as evidências antes de classificá-la como acontecimento confirmado.":event.summary}</p>

        {sale ? (
          <p><strong>Venda registrada para este horário:</strong>{" "}
            {countLabel(sale.registeredUnits,"unidade no caixa","unidades no caixa")}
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


function SaleCard({sale,timezone,visual}:{sale:PdvMonitoringSale;timezone:string;visual?:PdvSaleVisualInfo}) {
  const event=fiscalSaleEventDisplay(sale);
  const href=`/dashboard/events/pdv-sale?key=${encodeURIComponent(sale.key)}&at=${encodeURIComponent(sale.receivedAt)}`;
  return (
    <Link href={href} prefetch={false} className={styles.card}
      aria-label={`Ver detalhes da venda no PDV de ${formatMonitoringDateTime(sale.receivedAt,timezone)}`}
      data-source="pdv-legal">
      <PdvSaleThumbnail src={visual?.image?pdvSaleFrameHref(visual.image):null} mediaGeometry={visual?.mediaGeometry} videoReady={visual?.videoStatus==="ready"}/>
      <div className={styles.cardBody}>
        <div className={styles.cardHeading}>
          <div>
            <span>{sale.cameraName} · {sale.zoneName||`Caixa ${sale.terminalId}`} · Filial {sale.branchCode}</span>
            <h2>{visual?.comparison?.status==="possible_difference"?visual.comparison.title:event.headline}</h2>
          </div>
          <time dateTime={sale.receivedAt}>{formatMonitoringDateTime(sale.receivedAt,timezone)}</time>
        </div>
        <p><strong>{sale.hasPaymentRecord===true&&!sale.isReversed?"Vendidos":"Registrados no caixa"}: {sale.registeredUnits}</strong>{sale.hasItemCancellation?<> · Cancelados: {sale.cancelledUnits}</>:null}{visual?.localPreview?<> · <strong>1ª contagem: {visual.localPreview.first??"não determinada"}</strong> · <strong>2ª contagem: {visual.localPreview.second??"não determinada"}</strong></>:<> · <strong>Estimativa visual: {visual?.comparison?.possibleItems??"não determinada"}</strong></>}</p>
        {visual?.reviewDirection?<p><strong>{visual.reviewDirection==="more"?"Produtos a mais na imagem — conferir":"Produtos a menos na imagem — possível limitação da câmera"}</strong></p>:null}
        {visual?.counterReviewDescription?<p>{visual.counterReviewDescription}</p>:null}
        {visual?.localPreview?<><p><strong>Análise preliminar{visual.localPreview.status==="pending"?" — em preparação":visual.localPreview.status==="inconclusive"?" — inconclusiva":""}</strong></p><p>{visual.localPreview.description}</p>{visual.localPreview.luna?<p><strong>Conferência complementar:</strong> 1ª estimativa: {visual.localPreview.luna.first??"não determinada"} · Produtos simultâneos: {visual.localPreview.luna.second??"não determinada"}.</p>:null}{visual.localPreview.needsReview?<p>Confira o vídeo para esclarecer as diferenças. Não há conclusão sobre perda.</p>:null}</>:<p>{visual?.supplementary?.summary??visual?.comparison?.summary??(visual?.status==="analyzed"&&visual.description?visual.description:event.summary)}</p>}
        <div className={styles.meta}>
          <span data-state={event.kind==="reversed"?"irrelevant":"processing"}>{event.status}</span>
          {!visual?.localPreview&&visual?.comparison?<span data-state={visual.comparison.status==="possible_difference"?"pending":"processing"}>{visual.comparison.title}</span>:null}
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
    if(item.kind==="sale"&&item.sale)return <SaleCard key={`pdv-${item.key}`} sale={item.sale} timezone={timezone} visual={pdvVisual.get(item.sale.key)}/>;
    const event=rows[item.eventIndex!];
    return isProcessing(event)?(
      <article key={`analysis-${event.analysisJobId}`} className={eventCardClass}>
        <CardContents event={event} timezone={timezone} sale={matchedByEvent.get(event.id)} mediaGeometry={mediaGeometry[event.cameraId]} />
      </article>
    ):(
      <Link key={event.id} href={detailHref(event.id,detailParams)} prefetch={false} className={eventCardClass}>
        <CardContents event={event} timezone={timezone} mediaGeometry={mediaGeometry[event.cameraId]} />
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

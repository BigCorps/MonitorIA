import Link from "next/link";
import type { SearchEventRow } from "@/src/lib/event-search-data";
import type { TimelineSearchRow } from "@/src/lib/event-timeline-data";
import { eventTypeLabel } from "@/src/lib/event-labels";
import {
  formatMonitoringDateTime,
  formatMonitoringDuration,
} from "@/src/lib/monitoring-display";
import { EventThumbnailImage } from "./event-thumbnail";
import styles from "./events.module.css";
import type { PdvMonitoringSale } from "@/src/pdv-legal/monitoring-sales";
import { orderPdvMonitoringTimeline } from "@/src/pdv-legal/monitoring-timeline";
import { matchPdvSalesByTime } from "@/src/pdv-legal/monitoring-match";

type Row = SearchEventRow | TimelineSearchRow;
type Props = {
  rows: Row[];
  timezone?: string;
  emptyMessage?: string;
  detailParams?: Record<string, string>;
  pdvSales?: readonly PdvMonitoringSale[];
  pdvClockCalibrated?: boolean;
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

function CardContents({ event, timezone, sale }: {
  event: Row; timezone: string; sale?: PdvMonitoringSale;
}) {
  const processing = isProcessing(event);
  return (
    <>
      <div className={styles.thumbnail}>
        {event.thumbnailAssetId ? (
          <EventThumbnailImage assetId={event.thumbnailAssetId} />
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
          <span data-kind="review">Revisar</span>
        ) : event.humanVerdict === "irrelevant" ? (
          <span data-kind="irrelevant">Irrelevante</span>
        ) : null}
      </div>

      <div className={styles.cardBody}>
        <div className={styles.cardHeading}>
          <div>
            <span>{event.siteName} · {event.cameraName}</span>
            <h2>{event.headline}</h2>
          </div>
          <time>{formatMonitoringDateTime(event.startedAt, timezone)}</time>
        </div>

        <p>{event.summary}</p>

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
              <span>{eventTypeLabel(event.eventType)}</span>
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


function SaleCard({sale,timezone}:{sale:PdvMonitoringSale;timezone:string}) {
  return (
    <article className={styles.card} aria-label="Venda do caixa registrada">
      <div className={styles.thumbnail}>
        <img className={styles.fallbackLogo} src="/favicon.svg" alt=""/>
        <span>Venda do caixa</span>
      </div>
      <div className={styles.cardBody}>
        <div className={styles.cardHeading}>
          <div>
            <span>{sale.cameraName} · Conferência de produtos</span>
            <h2>Venda registrada</h2>
          </div>
          <time>{formatMonitoringDateTime(sale.receivedAt,timezone)}</time>
        </div>
        <p>A venda está disponível. Os acontecimentos da câmera serão
          exibidos quando a análise das imagens estiver pronta.</p>
        <div className={styles.meta}>
          <span>◎ {countLabel(sale.registeredUnits,"unidade registrada","unidades registradas")}</span>
          {sale.totalAmount!==null&&Number.isFinite(sale.totalAmount)?(
            <span>{new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(sale.totalAmount)}</span>
          ):null}
          {sale.hasItemCancellation?(
            <span>{countLabel(sale.cancelledUnits,"unidade cancelada","unidades canceladas")} no caixa</span>
          ):null}
          <span data-state="pending">Aguardando conferência das imagens</span>
        </div>
      </div>
    </article>
  );
}

export function EventList({
  rows,
  timezone = "America/Sao_Paulo",
  emptyMessage = "Nenhum acontecimento encontrado com esses filtros.",
  detailParams,
  pdvSales = [],
  pdvClockCalibrated = false,
}: Props) {
  const links=matchPdvSalesByTime(rows.map(event=>({
    id:event.id,cameraId:event.cameraId,startedAt:event.startedAt,
    endedAt:event.endedAt,
  })),pdvSales,pdvClockCalibrated);
  const saleMap=new Map(pdvSales.map(s=>[s.key,s]));
  const matchedByEvent=new Map(links.map(link=>[link.eventId,saleMap.get(link.saleKey)!]));
  const linkedSales=new Set(links.map(link=>link.saleKey));
  const awaitingSales=pdvSales.filter(s=>!linkedSales.has(s.key));
  if (!rows.length && !pdvSales.length) {
    return (
      <section className={styles.empty}>
        <span>SEM RESULTADOS</span>
        <h2>Nada encontrado</h2>
        <p>{emptyMessage}</p>
      </section>
    );
  }

  return (
    <div className={styles.list}>

      {(awaitingSales.length
        ? orderPdvMonitoringTimeline(rows,awaitingSales)
        : rows.map((event,index)=>({
            kind:"event" as const,key:event.id,when:event.startedAt,eventIndex:index,
          }))
      ).map(item => {
        if(item.kind==="sale"&&item.sale) {
          return <SaleCard key={`pdv-${item.key}`} sale={item.sale} timezone={timezone}/>;
        }
        const event=rows[item.eventIndex!];
        return isProcessing(event) ? (
          <article key={`analysis-${event.analysisJobId}`} className={styles.card}>
            <CardContents event={event} timezone={timezone} sale={matchedByEvent.get(event.id)} />
          </article>
        ) : (
          <Link key={event.id} href={detailHref(event.id,detailParams)}
            prefetch={false} className={styles.card}>
            <CardContents event={event} timezone={timezone} />
          </Link>
        );
      })}
    </div>
  );
}

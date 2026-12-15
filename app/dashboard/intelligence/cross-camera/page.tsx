import Link from "next/link";
import {loadDreamsMarketReview} from "@/src/lib/dreams-market-journey-data";
import {pdvSaleDetailHref} from "@/src/pdv-legal/sale-adjacent-navigation";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { getOrganizationSourceContext } from "@/src/lib/source-context";
import { getCrossCameraJourneys } from "@/src/lib/operations-data";
import { formatMonitoringDateTime } from "@/src/lib/monitoring-display";
import { IntelligencePageFrame } from "../intelligence-page-frame";
import styles from "./cross-camera.module.css";

export const metadata = { title: "Entre câmeras | MonitorIA" };
export const dynamic = "force-dynamic";

function approximateTravel(seconds: number) {
  const safeSeconds = Math.max(0, Math.round(seconds));

  if (safeSeconds < 60) {
    return `Aproximadamente ${safeSeconds} segundo${safeSeconds === 1 ? "" : "s"}`;
  }

  const minutes = Math.max(1, Math.round(safeSeconds / 60));
  return `Aproximadamente ${minutes} minuto${minutes === 1 ? "" : "s"}`;
}

function subjectLabel(subjectType: "person" | "vehicle") {
  return subjectType === "person" ? "Pessoa" : "Veículo";
}

function humanExplanation(subjectType: "person" | "vehicle") {
  if (subjectType === "person") {
    return "Os registros parecem mostrar a mesma pessoa, mas a MonitorIA não faz reconhecimento facial.";
  }

  return "Os registros parecem mostrar o mesmo veículo com base nas características visíveis e no intervalo entre as câmeras.";
}

function VisualRecord({
  assetId,
  eventId,
  cameraName,
  observedAt,
  timezone,
  position,
}: {
  assetId: string | null;
  eventId: string;
  cameraName: string;
  observedAt: string;
  timezone: string | null;
  position: "Primeiro registro" | "Segundo registro";
}) {
  return (
    <figure className={styles.visualRecord}>
      <Link
        href={`/dashboard/events/${eventId}`}
        className={styles.visualLink}
        aria-label={`Abrir ${position.toLowerCase()} em ${cameraName}`}
      >
        {assetId ? (
          <img
            src={`/api/storage-assets/${assetId}`}
            alt={`${position} em ${cameraName}`}
            loading="lazy"
          />
        ) : (
          <div className={styles.imageUnavailable}>
            <span>Imagem não disponível</span>
            <small>O registro ainda pode ser consultado.</small>
          </div>
        )}
      </Link>
      <figcaption>
        <span>{position}</span>
        <strong>{cameraName}</strong>
        <small>{formatMonitoringDateTime(observedAt, timezone)}</small>
      </figcaption>
    </figure>
  );
}

export default async function CrossCameraPage() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");

  const [journeys, sourceContext, marketReview] = await Promise.all([
    getCrossCameraJourneys(organization.id),
    getOrganizationSourceContext(organization.id),
    loadDreamsMarketReview(organization.id).catch(()=>null),
  ]);
  const enoughLiveCameras = sourceContext.liveCameraCount >= 2;

  return (
    <IntelligencePageFrame
      organizationName={organization.name}
      userEmail={user.email}
      eyebrow={`ENTRE CÂMERAS · ${organization.name.toUpperCase()}`}
      title="Entre câmeras"
      description={
        enoughLiveCameras
          ? "Veja quando registros recentes parecem mostrar uma passagem da mesma pessoa ou veículo entre câmeras conectadas do mesmo local."
          : "Este recurso usa duas ou mais câmeras conectadas continuamente. Ambientes de gravação permanecem independentes."
      }
      actions={
        <Link className="panel-primary-action" href="/dashboard/search">
          Perguntar à Pesquisa IA
        </Link>
      }
    >
      <section className={styles.notice}>
        <div className={styles.noticeIcon} aria-hidden="true">
          i
        </div>
        <div>
          <strong>Comparação visual, sem reconhecimento facial</strong>
          <p>
            A MonitorIA compara tempo e características visíveis dos registros.
            O resultado é uma possibilidade para ajudar na análise, não uma
            confirmação de identidade.
          </p>
        </div>
      </section>

      {marketReview?<section className={styles.cards} aria-label="Prevenção de perdas — Ideal Life">
        <article className={styles.card}>
          <header className={styles.cardHeader}><div><span className={styles.eyebrow}>Piloto · Ideal Life · últimas 24 horas</span><h2>Prevenção de perdas e jornada observada</h2></div><span className={styles.timeBadge}>Em validação</span></header>
          <p className={styles.route}>Compare movimentações, registros das câmeras e cupons dos dois caixas. O acesso da zona 6 só conta quando há passagem observada entre o acesso e o interior. Movimentos exclusivamente externos são ignorados. A correlação entre clipes é uma possibilidade, não uma confirmação de identidade ou pagamento individual.</p>
          {marketReview.status==="unavailable"?<p>Consulta temporariamente indisponível.</p>:<>
            <div className={styles.explanation}><strong>Movimentação de mercadoria para revisão</strong>
              {marketReview.gestures.length?marketReview.gestures.map(g=><p key={g.id}><Link href={"/dashboard/events/"+g.id}>{formatMonitoringDateTime(g.started_at,"America/Sao_Paulo")} · {g.headline}</Link></p>):<p>Nenhum sinal validado disponível nesta seleção. Isso não comprova ausência de perdas.</p>}
            </div>
            <div className={styles.explanation}><strong>Períodos observados e contexto dos dois PDVs</strong><p>O intervalo fiscal inclui dois minutos antes e depois de cada período. Cupom próximo não identifica comprador. Encerramento por inatividade não significa saída da loja. A ausência de cupom só é indicada com cobertura fiscal comprovada e após o prazo de atualização.</p></div>
            {marketReview.periods.length?marketReview.periods.map(p=><div key={p.id} className={styles.explanation}>
              <strong>{formatMonitoringDateTime(p.startedAt,"America/Sao_Paulo")} – {formatMonitoringDateTime(p.endedAt,"America/Sao_Paulo")}</strong>
              <p>{p.evidence.length} registro(s) visível(is) · {p.closureReason==="inactivity"?"Fim da observação por inatividade":"Fim do período registrado"} · {p.accessState==="same_event_roundtrip"?"Entrada e saída observadas no mesmo registro":p.accessState==="possible_session_roundtrip"?"Possível visita completa — conferir sequência":"Saída não confirmada"}</p>
              <p>{p.fiscal.paid} cupom(ns) com pagamento · {p.fiscal.cancelledWithoutPayment} cancelamento(s) sem pagamento registrado no intervalo consultado.</p>
              <p>{p.syncComplete?(p.fiscal.state==="no_receipt_in_window"?"Nenhum cupom registrado no intervalo consultado. Revisar a jornada; isso não indica furto.":p.fiscal.state==="cancelled_without_payment_in_window"?"Cancelamento sem pagamento no intervalo consultado. Conferir imagens e cupom; vínculo individual não confirmado.":"Intervalo fiscal coberto; nenhum vínculo individual com comprador é confirmado."):p.sourceComplete?"Lista fiscal consultada; trajetória ou cobertura da sincronização ainda não confirmada.":"Consulta fiscal parcial ou indisponível; não concluir ausência de compra."}</p>
              <div className={styles.cardFooter}>{p.evidence.map(e=><Link key={e.id} href={"/dashboard/events/"+e.id}>{formatMonitoringDateTime(e.started_at,"America/Sao_Paulo")} · {e.headline}</Link>)}</div>
              <div className={styles.cardFooter}>{p.fiscal.receipts.slice(0,8).map(s=><Link key={s.key} href={pdvSaleDetailHref(s)}>{s.hasItemCancellation||s.isReversed?"Cupom com cancelamento":"Cupom fiscal"} · {formatMonitoringDateTime(s.receivedAt,"America/Sao_Paulo")} · {s.zoneName??"Caixa "+s.terminalId}</Link>)}</div>
            </div>):<p>Não há períodos encerrados com evidências disponíveis nesta seleção.</p>}
          </>}
        </article>
      </section>:null}
      {enoughLiveCameras && journeys.length ? (
        <section className={styles.cards} aria-label="Passagens recentes entre câmeras">
          {journeys.map((journey) => (
            <article className={styles.card} key={journey.id}>
              <header className={styles.cardHeader}>
                <div>
                  <span className={styles.eyebrow}>
                    {journey.siteName} · {subjectLabel(journey.subjectType)}
                  </span>
                  <h2>Possível passagem entre câmeras</h2>
                  <p className={styles.route}>
                    {journey.fromCameraName} <span aria-hidden="true">→</span>{" "}
                    {journey.toCameraName}
                  </p>
                </div>
                <span className={styles.timeBadge}>
                  {approximateTravel(journey.travelSeconds)}
                </span>
              </header>

              <div className={styles.visualGrid}>
                <VisualRecord
                  assetId={journey.fromAssetId}
                  eventId={journey.fromEventId}
                  cameraName={journey.fromCameraName}
                  observedAt={journey.observedFrom}
                  timezone={journey.siteTimezone}
                  position="Primeiro registro"
                />
                <VisualRecord
                  assetId={journey.toAssetId}
                  eventId={journey.toEventId}
                  cameraName={journey.toCameraName}
                  observedAt={journey.observedTo}
                  timezone={journey.siteTimezone}
                  position="Segundo registro"
                />
              </div>

              <div className={styles.explanation}>
                <strong>O que a MonitorIA percebeu</strong>
                <p>{humanExplanation(journey.subjectType)}</p>
              </div>

              <footer className={styles.cardFooter}>
                <Link href={`/dashboard/events/${journey.fromEventId}`}>
                  Ver primeiro registro
                </Link>
                <Link href={`/dashboard/events/${journey.toEventId}`}>
                  Ver segundo registro
                </Link>
              </footer>
            </article>
          ))}
        </section>
      ) : (
        <section className={styles.empty}>
          <div className={styles.emptyIcon} aria-hidden="true">
            ↔
          </div>
          <div>
            <h2>Ainda não há passagens entre câmeras conectadas</h2>
            <p>
              {enoughLiveCameras
                ? "Quando dois registros de câmeras conectadas do mesmo local tiverem características e horários compatíveis, a comparação aparecerá aqui."
                : "Conecte pelo menos duas câmeras do mesmo local para usar esta análise. Os ambientes de gravação continuam disponíveis para arquivos avulsos."}
            </p>
          </div>
        </section>
      )}
    </IntelligencePageFrame>
  );
}

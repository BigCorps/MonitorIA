import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { getOperationalSessionDetail } from "@/src/lib/operational-session-data";
import {
  operationalSessionChapterLabel,
  operationalSessionOutcomeLabel,
  operationalSessionStatusLabel,
  operationalSessionTypeLabel,
} from "@/src/lib/operational-session-labels";
import {
  formatMonitoringDateTime,
  formatMonitoringDuration,
  monitoringConfidenceLabel,
} from "@/src/lib/monitoring-display";
import { DashboardSidebar } from "../../dashboard-sidebar";
import { DashboardSectionTabs } from "../../dashboard-section-tabs";
import { MonitoringAnalysisDetails } from "../../monitoring-analysis-details";
import styles from "../sessions.module.css";
import {EventThumbnailImage} from "../../events/event-thumbnail";
import {loadCameraDisplayGeometry} from "@/src/lib/camera-display-geometry";
import { loadPdvSessionEvidence } from "@/src/pdv-legal/session-evidence";
import { PdvSessionEvidence } from "./pdv-evidence";
import {loadRubiSessionPanel} from "@/src/pdv-legal/rubi-panel-service";
import {loadRubiDailyReview,rubiDailyScope,rubiLocalDay} from "@/src/pdv-legal/rubi-daily-review-service";
import {periodCategory,periodCategoryTitles} from "@/src/pdv-legal/rubi-daily-review";
import {loadRubiReviewObservations} from "@/src/pdv-legal/rubi-observation-review-service";
import {PdvSaleMedia} from "../../events/pdv-sale/sale-media";
import saleStyles from "../../events/pdv-sale/sale-details.module.css";
import { loadStoredVisualResult } from "@/src/pdv-legal/visual-dashboard";

export const dynamic = "force-dynamic";

type Params = Promise<{ sessionId: string }>;

function participantRoleLabel(role: string) {
  if (role === "staff") return "Equipe";
  if (role === "customer") return "Cliente provável";
  if (role === "delivery_person") return "Entregador provável";
  if (role === "visitor") return "Visitante provável";
  return "Pessoa observada";
}

export default async function SessionDetailPage({
  params,
}: {
  params: Params;
}) {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");

  const { sessionId } = await params;
  const session = await getOperationalSessionDetail(
    organization.id,
    sessionId,
  );

  if (!session) notFound();
  const mediaGeometry=(await loadCameraDisplayGeometry(organization.id,[session.cameraId]))[session.cameraId];
  const pdv=await loadPdvSessionEvidence(organization.id,sessionId);
  const visualResult=pdv?await loadStoredVisualResult(organization.id,sessionId):null;
  const [rubiSession,rubiObservations]=await Promise.all([
    loadRubiSessionPanel(user.id,organization.id,session),
    loadRubiReviewObservations(user.id,organization.id,session),
  ]);

  const scope=rubiDailyScope(organization.id);
  const review=scope&&scope.config.scope[0].camera===session.cameraId?await loadRubiDailyReview(user.id,organization.id,rubiLocalDay(new Date(session.startedAt))):null;
  const fiscalCandidate=review?.state==="report"?review.candidates.get(session.id):undefined;
  const saleReference=review?.state==="report"&&fiscalCandidate?.factId?review.saleReferences.get(fiscalCandidate.factId):undefined;
  const visualReview=review?.state==="report"?review.visualReviews.get(session.id):undefined;
  const reviewTitle=review?review.state==="awaiting"?"Aguardando relatório diário":periodCategoryTitles[periodCategory(fiscalCandidate,saleReference,!!visualReview)]:null;
  return (
    <main className="dashboard-shell">
      <DashboardSidebar
        organizationName={organization.name}
        userEmail={user.email}
        active="sessions"
      />

      <section className="dashboard-content">
        <div className={styles.detailHeader}>
          <Link className={styles.backLink} href="/dashboard/sessions">
            ← Voltar aos períodos
          </Link>

          <header className="dashboard-header">
            <div>
              <span className="dashboard-eyebrow">
                {operationalSessionTypeLabel(
                  session.sessionType,
                ).toUpperCase()}
              </span>
              <h1>{reviewTitle??session.title}</h1>
              <p>{reviewTitle?"Conferência do período nas duas câmeras":session.summary}</p>
            </div>

            <Link className="panel-primary-action" href="/dashboard/events">
              Ver acontecimentos
            </Link>
          </header>
        </div>

        <DashboardSectionTabs group="monitoring" dailyFiscalReview={Boolean(reviewTitle)}/>
        {reviewTitle?<section className={saleStyles.panel}><h2>Conferência automática</h2>
          {visualReview?<p>{visualReview}</p>:null}
          {saleReference?<><p><strong>Venda no horário: {saleReference.title}.</strong> {saleReference.summary}</p>
            <div className={styles.summaryGrid}>
              <div className={styles.summaryMetric}><span>Vendidos na transação</span><strong>{saleReference.sold??"—"}</strong></div>
              <div className={styles.summaryMetric}><span>Encontrados na venda</span><strong>{saleReference.found??"—"}</strong></div>
              <div className={styles.summaryMetric}><span>Itens cancelados na venda</span><strong>{saleReference.cancelledUnits}</strong></div>
            </div></>:fiscalCandidate?.kind==="cancelled"?<p>Transação cancelada no intervalo. Confira se o produto foi devolvido ou retirado.</p>:fiscalCandidate?.kind==="pending"?<p>Transação pendente no intervalo.</p>:fiscalCandidate?.kind==="sale"?<p>Venda registrada no intervalo; análise da venda indisponível.</p>:null}
          <p className={saleStyles.caution}>{review?.state==="awaiting"?"A classificação depende do relatório diário que chega após as 00h01.": "A visita ainda aguarda conciliação individual. O resultado da venda no horário não comprova a quantidade levada por esta pessoa; ausência de correspondência não significa ausência de compra."}</p></section>:null}
        {pdv ? <PdvSessionEvidence organizationId={organization.id} sessionId={sessionId}
          cameraId={pdv.cameraId} zoneId={pdv.zoneId} branchId={pdv.branchId} terminalId={pdv.terminalId}
          storedResult={visualResult} reason={pdv.coverage.reason} gapCount={pdv.coverage.gaps.length} clips={pdv.clips} /> : null}

        {rubiSession ? <section className={saleStyles.panel} aria-label="Conferência privada das duas câmeras">
          <div className={saleStyles.sectionHeading}><div><h2>Vídeos do período</h2></div></div>
          {rubiSession.state==="available" ? <>
            <p>{formatMonitoringDateTime(new Date(rubiSession.startMs).toISOString(),session.timezone)} a {" "}
              {formatMonitoringDateTime(new Date(rubiSession.endMs).toISOString(),session.timezone)}</p>
            <p className={saleStyles.caution}>{rubiSession.kind==="verified_visit"
              ? "Origem e intervalo do par verificados. O vínculo fiscal e as quantidades permanecem em revisão."
              : "Gravações aproximadas do período, para conferência. Os limites de entrada e saída e o sincronismo ainda não estão comprovados."}
              {" "}A falta de vínculo não comprova ausência de pagamento.</p>
            <PdvSaleMedia period images={[]} posterUrl={null} videos={[
              {id:"geral",label:"Câmera Geral",url:rubiSession.generalPath},
              {id:"caixa",label:"Câmera Caixa",url:rubiSession.checkoutPath},
            ]}/>
          </> : <p className={saleStyles.caution}>Os vídeos da Geral e do Caixa estão aguardando montagem ou conferência de disponibilidade. Esta situação não confirma compra ou falta de pagamento.</p>}
        </section> : null}

        {rubiObservations.length || rubiSession ? <section className={styles.timelineCard} aria-label="Observações da câmera Geral">
          <div className={styles.sectionHeading}><div><h2>Observações da câmera Geral</h2></div></div>
          <p className={saleStyles.caution}>Trechos analisados localmente, em revisão. Não representam visitas completas, quantidades de produtos ou confirmação de pagamento.</p>
          <div className={styles.outcomeList}>
            {!rubiObservations.length ? <p>As observações locais deste período ainda não estão disponíveis para conferência.</p> : null}
            {rubiObservations.map(observation=><div className={styles.outcome} key={observation.eventId}>
              <strong>{formatMonitoringDateTime(observation.startedAt,session.timezone)} a {formatMonitoringDateTime(observation.endedAt,session.timezone)}</strong>
              <p>{observation.usableSamples} de {observation.sampleCount} amostras com localização visual utilizável.</p>
              <Link href={`/dashboard/events/${observation.eventId}`}>Ver acontecimento</Link>
            </div>)}
          </div>
        </section> : null}

        <section className={styles.summaryCard}>
          <div className={styles.summaryGrid}>
            <div className={styles.summaryMetric}>
              <span>Situação</span>
              <strong>
                {operationalSessionStatusLabel(session.status)}
              </strong>
            </div>
            <div className={styles.summaryMetric}>
              <span>Duração</span>
              <strong>
                {formatMonitoringDuration(session.durationSeconds)}
              </strong>
            </div>
            <div className={styles.summaryMetric}>
              <span>Início</span>
              <strong>
                {formatMonitoringDateTime(
                  session.startedAt,
                  session.timezone,
                )}
              </strong>
            </div>
            <div className={styles.summaryMetric}>
              <span>Fim / último registro</span>
              <strong>
                {formatMonitoringDateTime(
                  session.endedAt,
                  session.timezone,
                )}
              </strong>
            </div>
            <div className={styles.summaryMetric}>
              <span>{reviewTitle?"Pessoas observadas (estimativa)":"Clientes ou visitantes"}</span>
              <strong>{reviewTitle?(session.probablePeopleCount>0?session.probablePeopleCount:"—"):session.probableCustomerCount}</strong>
            </div>
            <div className={styles.summaryMetric}>
              <span>Equipe</span>
              <strong>{reviewTitle&&session.probableStaffCount===0?"—":session.probableStaffCount}</strong>
            </div>
          </div>
        </section>

        <section className={styles.participantsCard}>
          <div className={styles.sectionHeading}>
            <div>
              <span>PARTICIPANTES</span>
              <h2>Quem apareceu neste período</h2>
            </div>
          </div>

          <div className={styles.participantList}>
            {session.participants.length ? (
              session.participants.map((participant) => (
                <div className={styles.participant} key={participant.id}>
                  <strong>
                    {participant.staffLabel ??
                      participantRoleLabel(participant.role)}
                  </strong>
                  <p>
                    {participantRoleLabel(participant.role)} · observado de{" "}
                    {formatMonitoringDateTime(
                      participant.firstSeenAt,
                      session.timezone,
                    )}{" "}
                    até{" "}
                    {formatMonitoringDateTime(
                      participant.lastSeenAt,
                      session.timezone,
                    )}
                  </p>
                </div>
              ))
            ) : (
              <div className={styles.participant}>
                <strong>Sem participante identificado no período</strong>
                <p>
                  A atividade pode ter sido registrada por uma mudança no
                  ambiente, objeto ou equipamento.
                </p>
              </div>
            )}
          </div>
        </section>

        <section className={styles.outcomesCard}>
          <div className={styles.sectionHeading}>
            <div>
              <span>RESULTADO OBSERVADO</span>
              <h2>Como este período terminou</h2>
            </div>
          </div>

          <div className={styles.outcomeList}>
            {session.outcomes.length ? (
              session.outcomes.map((outcome) => (
                <div className={styles.outcome} key={outcome.code}>
                  <strong>
                    {operationalSessionOutcomeLabel(outcome.code)}
                  </strong>
                  <p>{outcome.description}</p>
                </div>
              ))
            ) : (
              <div className={styles.outcome}>
                <strong>Sem resultado visual conclusivo</strong>
                <p>
                  Não houve imagem suficiente para confirmar um desfecho
                  específico deste período.
                </p>
              </div>
            )}
          </div>
        </section>

        <section className={styles.timelineCard}>
          <div className={styles.sectionHeading}>
            <div>
              <span>REGISTROS DESTE PERÍODO</span>
              <h2>O que formou esta atividade</h2>
            </div>
            <small>
              {session.chapterCount} registro
              {session.chapterCount === 1 ? "" : "s"} relacionado
              {session.chapterCount === 1 ? "" : "s"}
            </small>
          </div>

          <div className={styles.timeline}>
            {session.chapters.map((chapter, index) => (
              <article className={styles.chapter} key={chapter.id}>
                <div className={styles.chapterImage}>
                  {chapter.thumbnailAssetId ? (
                    <EventThumbnailImage assetId={chapter.thumbnailAssetId} mediaGeometry={mediaGeometry} fallbackClassName={styles.fallbackLogo}/>
                  ) : (
                    <img className={styles.fallbackLogo} src="/favicon.svg" alt="" />
                  )}
                </div>
                <div className={styles.chapterBody}>
                  <span>
                    REGISTRO {index + 1} ·{" "}
                    {operationalSessionChapterLabel(
                      chapter.chapterType,
                    )}
                  </span>
                  <h3>{chapter.headline}</h3>
                  <p>
                    {formatMonitoringDateTime(
                      chapter.startedAt,
                      session.timezone,
                    )}{" "}
                    · {chapter.summary}
                  </p>
                  <Link href={`/dashboard/events/${chapter.eventId}`}>
                    Ver acontecimento →
                  </Link>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className={styles.analysisDetailsWrap}>
          <MonitoringAnalysisDetails
            title="Detalhes da análise"
            description="Informações adicionais sobre o agrupamento e o nível de certeza."
          >
            <div className={styles.technicalGrid}>
              <dl>
                <div>
                  <dt>Tipo do período</dt>
                  <dd>
                    {operationalSessionTypeLabel(session.sessionType)}
                  </dd>
                </div>
                <div>
                  <dt>Nível de certeza</dt>
                  <dd>
                    {monitoringConfidenceLabel(session.confidence)} ·{" "}
                    {Math.round(session.confidence * 100)}%
                  </dd>
                </div>
                <div>
                  <dt>Registros relacionados</dt>
                  <dd>{session.chapterCount}</dd>
                </div>
                <div>
                  <dt>Resultado usado</dt>
                  <dd>
                    {operationalSessionOutcomeLabel(
                      session.outcomeCode,
                    )}
                  </dd>
                </div>
                {session.closureReason ? (
                  <div>
                    <dt>Motivo técnico do encerramento</dt>
                    <dd>{session.closureReason}</dd>
                  </div>
                ) : null}
              </dl>

              <p className={styles.technicalNote}>
                Pessoas e correspondências entre registros são estimativas
                visuais. A MonitorIA não usa reconhecimento facial para
                identificar pessoas.
              </p>
            </div>
          </MonitoringAnalysisDetails>
        </section>
      </section>
    </main>
  );
}


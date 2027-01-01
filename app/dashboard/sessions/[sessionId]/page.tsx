import {loadScopedRescues} from "@/src/pdv-legal/rubi-rescue-service";
import {periodContextVideos} from "@/src/pdv-legal/rubi-period-media";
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
import {PeriodParts} from "./period-parts";
import {loadPartIndex} from "@/src/pdv-legal/rubi-period-map-service";
import {RubiContextEvidence} from "../rubi-context-evidence";
import {loadReviewContext} from "@/src/pdv-legal/rubi-continuity-service";
import {loadRubiSessionPanel} from "@/src/pdv-legal/rubi-panel-service";
import {loadRubiDailyReview,loadRubiAttemptedItems,rubiDailyScope,rubiLocalDay} from "@/src/pdv-legal/rubi-daily-review-service";
import {periodCategory,periodCategoryTitles,periodSelection,periodNavigation,periodHref,periodDescription,dailyPeriodOrdinals} from "@/src/pdv-legal/rubi-daily-review";
import {HumanPeriodReview} from "./human-review";
import {readHumanPeriodReview} from "@/src/pdv-legal/rubi-human-review-service";
import {adjacentReview} from "@/src/pdv-legal/rubi-product-continuity";
import {periodStationWindows} from "@/src/pdv-legal/rubi-period-evidence";
import {loadRubiReviewObservations} from "@/src/pdv-legal/rubi-observation-review-service";
import {PeriodJourney} from "./period-journey";
import {periodJourney} from "@/src/pdv-legal/rubi-period-journey";
import {periodReviewAnchor} from "@/src/pdv-legal/rubi-period-review";
import {PdvSaleMedia} from "../../events/pdv-sale/sale-media";
import saleStyles from "../../events/pdv-sale/sale-details.module.css";
import detailStyles from "../../events/[eventId]/event-detail.module.css";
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
  params,searchParams,
}: {
  params: Params;
  searchParams?: Promise<Record<string,string|string[]|undefined>>;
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
  const partParam=(await searchParams)?.parte;
  const requestedPart=typeof partParam==="string"&&/^[1-9][0-9]{0,2}$/.test(partParam)?Number(partParam):1;
  const [rubiSession,rubiObservations]=await Promise.all([
    loadRubiSessionPanel(user.id,organization.id,session,requestedPart),
    loadRubiReviewObservations(user.id,organization.id,session),
  ]);

  const segment=rubiSession?.segment;
  const currentSession=session;
  const segmentNav=(segmentHref:(n:number)=>string)=>segment?<nav aria-label="Trechos do período" style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:12}}>
            {segment.number>1?<Link className="panel-secondary-action" prefetch={false} href={segmentHref(segment.number-1)}>← Trecho anterior</Link>:null}
            <span><strong>Trecho {segment.number} de {segment.count}</strong><br/>
              {formatMonitoringDateTime(new Date(segment.startMs).toISOString(),currentSession.timezone)} a {" "}
              {formatMonitoringDateTime(new Date(segment.endMs).toISOString(),currentSession.timezone)}</span>
            {segment.number<segment.count?<Link className="panel-secondary-action" prefetch={false} href={segmentHref(segment.number+1)}>Próximo trecho →</Link>:null}
          </nav>:null;
  const scope=rubiDailyScope(organization.id);
  // Read the human-review token before the fiscal data. A correction while
  // rendering the page invalidates the token on submit, even with the same count.
  const day=rubiLocalDay(new Date(session.startedAt));
  const humanReview=scope&&rubiSession?.state==="available"&&day<rubiLocalDay()
    ?await readHumanPeriodReview(user.id,organization.id,session,day):null;
  const review=scope&&scope.config.scope[0].camera===session.cameraId?await loadRubiDailyReview(user.id,organization.id,day,session):null;
  const fiscalCandidate=review?.state==="report"?review.candidates.get(session.id):undefined;
  const saleReference=review?.state==="report"&&fiscalCandidate?.factId?review.saleReferences.get(fiscalCandidate.factId):undefined;
  const visualReview=review?.state==="report"?review.visualReviews.get(session.id):undefined;
  const reviewTitle=review?review.state==="awaiting"?"Aguardando relatório diário":periodCategoryTitles[periodCategory(fiscalCandidate,saleReference,!!visualReview)]:null;
  // The Rubi's fiscal-period view uses the event detail pattern; the
  // existing generic session page remains untouched for other organizations.
  if(reviewTitle&&review){
    const selection=periodSelection(review.day??rubiLocalDay(new Date(session.startedAt)),(await searchParams)??{});
    const navigation=review.state==="report"?periodNavigation(review,selection,session.id):null;
    const segmentHref=(n:number)=>periodHref(selection,session.id)+"&parte="+n+"#videos";
    const listHref=periodHref({...selection,page:navigation?.page??selection.page});
    const ordinal=review.state==="report"?dailyPeriodOrdinals(review.rows).get(session.id):undefined;
    const nav=()=> <nav className={detailStyles.eventNavigation} aria-label="Navegação entre períodos">
      {navigation?.previous?<Link className={detailStyles.eventNavigationItem} href={periodHref({...selection,page:navigation.page},navigation.previous.w.id)}><span>← Período anterior</span><strong>{formatMonitoringDateTime(navigation.previous.w.started_at,session.timezone)}</strong></Link>:<span className={detailStyles.eventNavigationItem+" "+detailStyles.eventNavigationDisabled}><span>← Anterior</span><strong>Início da seleção</strong></span>}
      <Link className={detailStyles.eventNavigationBack} href={listHref}>Ver todos os períodos</Link>
      {navigation?.next?<Link className={detailStyles.eventNavigationItem+" "+detailStyles.eventNavigationNext} href={periodHref(selection,navigation.next.w.id)}><span>Próximo período →</span><strong>{formatMonitoringDateTime(navigation.next.w.started_at,session.timezone)}</strong></Link>:<span className={detailStyles.eventNavigationItem+" "+detailStyles.eventNavigationNext+" "+detailStyles.eventNavigationDisabled}><span>Próximo →</span><strong>Fim da seleção</strong></span>}
    </nav>;
    const attempted=review.state==="report"?await loadRubiAttemptedItems(user.id,organization.id,review.day!,fiscalCandidate):null;
    const human=review.state==="report"&&review.day===day&&review.reportContext!==null?humanReview:null;
    const stationWindows=periodStationWindows(session,rubiObservations);
    const focus={a:segment?.startMs??Date.parse(session.startedAt),b:segment?.endMs??Date.parse(session.endedAt)};
    const canReview=day>="2026-12-30"&&scope?.config.bindings.siteId===session.siteId&&
      ["visitor_stay","customer_service"].includes(session.sessionType)&&["completed","closed_by_inactivity"].includes(session.status);
    const [context,backups]=await Promise.all([
      canReview?loadReviewContext(user.id,organization.id,day,[focus]):null,
      canReview&&day==="2026-12-31"&&review.state==="report"&&review.day===day
        ?loadScopedRescues(organization.id,focus):[],
    ]);
    const alternatives=canReview&&review.state==="report"&&review.day===day
      ?periodContextVideos(focus,context?.[0]??[],backups):[];
    const samples=rubiObservations.flatMap(o=>o.product?[{...o.product,eventId:o.eventId,
      reason:o.sequence?.reason,adjacent:canReview?adjacentReview(segment,o.sequence):null}]:[]);
    const trails=rubiObservations.flatMap(o=>o.trail?[{...o.trail,eventId:o.eventId}]:[]);
    const checkDoor=samples.some(s=>s.hands!==null||s.counter!==null)&&stationWindows.some(w=>
      w.kind==="door"&&!trails.some(t=>t.eventId===w.eventId&&w.fromMs<=t.doorFromMs&&t.doorFromMs<=w.lastMs));
    const visible=(n:number|null,read:boolean)=>n!==null?"≈ "+n:read?"Inconclusivo":"Sem amostra";
    const reportContext=review.state==="report"?review.reportContext:null;
    const clock=new Intl.DateTimeFormat("pt-BR",{timeZone:session.timezone,hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
    const details=saleReference?.fiscalDetails;
    const bought=details?.items?.filter(i=>Number(i.quantity)>Number(i.cancelledQuantity));
    const cancelled=details?.items?.filter(i=>Number(i.cancelledQuantity)>0);
    const journey=canReview&&scope?periodJourney({
      session,observations:rubiObservations,windows:stationWindows,context:reportContext,human,segment,
      itemCancelled:!!(cancelled?.length||saleReference?.itemCancellation),
      anchor:segment?periodReviewAnchor({
        id:session.id,organization_id:organization.id,site_id:session.siteId,camera_id:session.cameraId,
        session_type:session.sessionType,status:session.status,started_at:session.startedAt,
        ended_at:session.endedAt,chapter_count:session.chapterCount,
      },scope.config.bindings,scope.config.scope[0].camera,Date.now(),true):null,
    }):null;
    const quantity=(n:number)=>new Intl.NumberFormat("pt-BR",{maximumFractionDigits:3}).format(n);
    const money=(n:number)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(n);
    const method={cash:"Dinheiro",pix:"Pix",debit:"Cartão de débito",credit:"Cartão de crédito",other:"Outro",unknown:"Não informado"} as const;
    return <main className="dashboard-shell">
      <DashboardSidebar organizationName={organization.name} userEmail={user.email} active="sessions"/>
      <section className="dashboard-content">
        <div className={styles.detailHeader}><Link className={styles.backLink} href={listHref}>← Voltar aos períodos</Link>
          <header className="dashboard-header"><div><span className="dashboard-eyebrow">PERÍODO · GERAL E CAIXA</span><h1>{reviewTitle}{ordinal!==undefined?" – Período #"+ordinal:""}</h1><p>{formatMonitoringDateTime(session.startedAt,session.timezone)} · {formatMonitoringDuration(session.durationSeconds)}</p></div></header>
        </div>
        <DashboardSectionTabs group="monitoring" dailyFiscalReview/>
        {nav()}
        <section className={saleStyles.panel}>
          <div className={saleStyles.sectionHeading}><h2>Conferência da visita</h2></div>
          <p>{review.state==="awaiting"?"Aguardando as vendas do dia.":periodDescription(fiscalCandidate,saleReference,visualReview)}</p>
          {journey?<PeriodJourney journey={journey} timezone={session.timezone} segmentHref={segmentHref} manual={!!human}/>:null}
          <div className={styles.summaryGrid}>
            <div className={styles.summaryMetric}><span>Pessoas observadas</span><strong>{session.probablePeopleCount>0?"≈ "+session.probablePeopleCount:"—"}</strong></div>
            <div className={styles.summaryMetric}><span>Na saída · conferência manual</span><strong>{human?.units??"Em revisão"}</strong></div>
            <div className={styles.summaryMetric}><span>Vendidos no horário</span><strong>{saleReference?.sold??"—"}</strong></div>
            <div className={styles.summaryMetric}><span>Encontrados no caixa no horário</span><strong>{saleReference?.found??"—"}</strong></div>
          </div>
        </section>
        <section className={saleStyles.panel} id="videos">
          <div className={saleStyles.sectionHeading}><h2>Imagens e vídeos</h2></div>
          {segmentNav(segmentHref)}
          {canReview&&segment&&review.state==="report"?<PeriodParts
            key={session.id+"-"+segment.number+"-"+segment.startMs+"-"+segment.endMs}
            sessionId={session.id} href={periodHref(selection,session.id)} timezone={session.timezone} loadIndexAction={loadPartIndex}
            cursor={{number:segment.number,count:segment.count,startMs:segment.startMs,endMs:segment.endMs}}/>:null}
          {rubiSession?.state==="available"?<>
            <p>{rubiSession.kind==="verified_visit"?"Vídeos da visita":"Trecho aproximado nas duas câmeras"}</p>
            <PdvSaleMedia key={rubiSession.generalPath} period images={[]} posterUrl={null} alternatives={alternatives} videos={[
              {id:"geral",label:"Câmera Geral",url:rubiSession.generalPath},
              {id:"caixa",label:"Câmera Caixa",url:rubiSession.checkoutPath}]}/>
          </>:alternatives.length?<PdvSaleMedia key={session.id+"-"+focus.a+"-"+focus.b}
            period images={[]} posterUrl={null} videos={alternatives}/>:<p>{segment?"Os dois vídeos deste trecho ainda não estão disponíveis juntos. Os demais trechos podem ser consultados separadamente.":"Os dois vídeos ainda não estão disponíveis juntos. Confira os registros disponíveis abaixo."}</p>}
          {canReview?<RubiContextEvidence key={session.id+"-"+focus.a} rows={context?.[0]??null} focus={focus}/>:null}
          <div className={styles.rubiEvidenceGrid}>{session.chapters.map(ch=><Link key={ch.id} className={styles.rubiEvidenceLink} href={"/dashboard/events/"+ch.eventId}>
            {ch.thumbnailAssetId?<EventThumbnailImage assetId={ch.thumbnailAssetId} mediaGeometry={mediaGeometry} fallbackClassName={styles.fallbackLogo}/>:null}
            <span>{formatMonitoringDateTime(ch.startedAt,session.timezone)}</span><strong>{ch.headline}</strong>
            <span>{ch.summary}</span><span>Conferir acontecimento</span>
          </Link>)}</div>
        </section>
        <section className={saleStyles.panel}>
          <div className={saleStyles.sectionHeading}><h2>O que aconteceu durante o período</h2></div>
          {session.summary?<p>{session.summary}</p>:null}
          {session.participants.length?<div className={styles.summaryGrid}>{session.participants.map((person,i)=><div className={styles.summaryMetric} key={person.id}>
            <span>Pessoa observada {i+1} · {participantRoleLabel(person.role)}</span>
            <strong>{formatMonitoringDateTime(person.firstSeenAt,session.timezone)} – {formatMonitoringDateTime(person.lastSeenAt,session.timezone)}</strong>
          </div>)}</div>:null}
          {session.outcomes.length?<div className={styles.outcomeList}>{session.outcomes.map((outcome,i)=><div className={styles.outcome} key={outcome.code+":"+i}>
            <strong>{operationalSessionOutcomeLabel(outcome.code)}</strong><p>{outcome.description}</p>
          </div>)}</div>:null}
          {journey&&session.chapters.length?null:session.chapters.length?<div className={styles.outcomeList}>{session.chapters.map(ch=><div className={styles.outcome} key={ch.id}>
            <strong>{formatMonitoringDateTime(ch.startedAt,session.timezone)} · {ch.headline}</strong>
            <p>{ch.summary}</p><Link href={"/dashboard/events/"+ch.eventId}>Conferir registro</Link>
          </div>)}</div>:<p>Não há registros de atividade disponíveis para este período.</p>}
          {stationWindows.length?<details open={!journey&&stationWindows.length<=4}>
            <summary>Trechos para conferir na câmera Geral ({stationWindows.length})</summary>
            <p>Os horários ajudam a localizar as imagens. A proximidade da porta não confirma entrada ou saída.</p>
            <div className={styles.outcomeList}>{stationWindows.slice(0,32).map(w=><Link key={w.eventId+w.kind+w.fromMs} href={"/dashboard/events/"+w.eventId}>
              {clock.format(w.fromMs)} – {clock.format(w.lastMs)} · {w.kind==="door"?"Movimento perto da porta":w.kind==="remove"?"Possível retirada de produto":w.kind==="return"?"Possível devolução de produto":"Movimentação de produtos inconclusiva"}
            </Link>)}</div>
            {stationWindows.length>32?<p>Os primeiros 32 trechos estão na lista. Confira os demais nos acontecimentos do período.</p>:null}
          </details>:null}
          {rubiObservations.length?<p>A câmera Geral analisou {rubiObservations.length} {rubiObservations.length===1?"trecho":"trechos"} deste período. Confira os movimentos nas imagens antes de contar os itens.</p>:null}
        </section>
        {day>="2026-12-30"?<section className={saleStyles.panel}>
          <div className={saleStyles.sectionHeading}><h2>Produtos nas imagens</h2></div>
          {trails.length?<>
            <h3>Movimento do interior até a porta · câmera Geral</h3>
            <p>A sequência de imagens termina na soleira. Ela não confirma a travessia, a identidade de quem aparece ou se os produtos são os mesmos.</p>
            <div className={styles.outcomeList}>{trails.map(t=><div className={styles.outcome} key={t.eventId}>
              <strong>{clock.format(t.fromMs)} – {clock.format(t.lastMs)} · Sequência para conferir</strong>
              {t.removalAtMs!==null?<p>{clock.format(t.removalAtMs)} · Possível retirada de produto</p>:null}
              {t.handsAtMs!==null?<p>{clock.format(t.handsAtMs)} · Indício de produto nas mãos no interior</p>:null}
              <p>{clock.format(t.doorFromMs)} – {clock.format(t.lastMs)} · Na soleira<br/>
                {t.doorHands!==null?"Estimativa de itens visíveis nas mãos · ≈ "+t.doorHands:"Quantidade nas mãos inconclusiva"}
              </p>
              <Link href={"/dashboard/events/"+t.eventId}>Conferir a sequência na Geral</Link>
            </div>)}</div>
          </>:null}
          {checkDoor?<p>Há movimento perto da porta sem uma sequência contínua que o ligue aos produtos. Confira os trechos da porta na câmera Geral antes de avaliar a saída.</p>:null}
          {samples.length?<>
            <h3>Estimativas por câmera</h3>
            <p>Cada estimativa exige ao menos dois quadros da mesma câmera. O mesmo produto pode aparecer várias vezes. Os relógios das câmeras podem divergir.</p>
            <div className={styles.outcomeList}>{samples.map(s=><div className={styles.outcome} key={s.eventId}>
              <strong>{clock.format(s.atMs)} · Referência da Geral</strong>
              <p>Nas mãos · {visible(s.hands,s.generalRead)}<br/>Na bancada do caixa · {visible(s.counter,s.checkoutRead)}</p>
              {s.reason==="repeat"?<p>Há quadros repetidos. Confira uma única vez e mantenha a saída em aberto.</p>:null}
              {s.reason==="overlap"?<p>Os horários de dois acontecimentos coincidem. Confira cada um separadamente.</p>:null}
              {s.reason==="return"?<p>Possível devolução. Confira separadamente antes de avaliar a saída.</p>:null}
              {s.reason==="unsupported"||s.reason==="unpaired"?<p>Faltam imagens correspondentes com leitura suficiente nas duas câmeras. Itens sobrepostos exigem conferência.</p>:null}
              {s.reason==="noApproach"?<p>Há imagens das duas câmeras, mas falta uma sequência contínua das mãos até a porta.</p>:null}
              {s.reason==="approach"?<p>Confira a bancada no horário da leitura das mãos e acompanhe a câmera Geral até a soleira. A saída dos itens permanece indeterminada.</p>:null}
              {s.adjacent!==null?<p>A mesma sequência ocupa dois trechos. Não some as leituras.{" "}
                <Link prefetch={false} href={segmentHref(s.adjacent)}>Consultar trecho {s.adjacent}</Link></p>:null}
              <Link href={"/dashboard/events/"+s.eventId}>Conferir acontecimento</Link>
            </div>)}</div>
            <p>Confira a saída no vídeo. As estimativas não se somam e não identificam quem pagou.</p>
          </>:<p>Ainda não há contagem visual disponível para este período. Confira as retiradas, as devoluções e a saída nas imagens.</p>}
          {human&&(human.taken!==null||human.returned!==null||human.units!==null)?<div className={styles.summaryGrid}>
            <div className={styles.summaryMetric}><span>Retiradas · manual</span><strong>{human.taken??"—"}</strong></div>
            <div className={styles.summaryMetric}><span>Devoluções · manual</span><strong>{human.returned??"—"}</strong></div>
            <div className={styles.summaryMetric}><span>Na saída · manual</span><strong>{human.units??"—"}</strong></div>
          </div>:null}
        </section>:null}
        <section className={saleStyles.panel} id="transacoes">
          <div className={saleStyles.sectionHeading}><h2>Transações no horário</h2></div>
          {reportContext?.length?<div className={styles.outcomeList}>
            {reportContext.map((r,i)=><div className={styles.outcome} key={i}>
              <strong>{clock.format(r.atMs)} · {r.channel}</strong> · {fiscalCandidate?.cancelledTransactionTimes?.length&&r.status==="Transação cancelada"&&r.channel==="Caixa"?<strong>{r.status}</strong>:r.status}
            </div>)}
            <p>O horário do registro não confirma quem fez a compra.{reportContext.some(r=>r.channel==="Aplicativo")?" A retirada de uma compra pelo aplicativo pode ocorrer em outro horário.":""}</p>
          </div>:null}
          {reportContext?.length&&fiscalCandidate?.kind==="ambiguous"&&fiscalCandidate.cancelledTransactionTimes?.length?
            <p>Confira nas duas câmeras se houve devolução ou outra tentativa de pagamento. O relatório informa a hora da transação, que pode ser diferente da hora do cancelamento.</p>:null}
          {fiscalCandidate?.kind==="sale"?<>
            <p>Esta venda do caixa aparece aqui pelo horário. A conferência manual dos comprovantes fica separada.</p>
            <h3>Produtos da venda no horário</h3>
            {bought?.length?<div className={saleStyles.itemList}>{bought.map(i=><div className={saleStyles.item} key={i.lineId}><strong>{i.name}</strong><span>{quantity(Number(i.quantity)-Number(i.cancelledQuantity))} {i.unit} · {money(Number(i.unitPrice))} por {i.unit}</span></div>)}</div>:<p>Lista de produtos indisponível.</p>}
            <h3>Itens cancelados nessa venda</h3>
            {cancelled?.length?<div className={saleStyles.itemList}>{cancelled.map(i=><div className={saleStyles.item} key={i.lineId}><strong>{i.name}</strong><span>{quantity(Number(i.cancelledQuantity))} {i.unit}{i.cancelledAt? " · "+formatMonitoringDateTime(i.cancelledAt,session.timezone):""}</span></div>)}</div>:<p>Cancelamentos por produto não informados pelo relatório.</p>}
            <h3>Pagamento dessa venda</h3>
            {details?.payments?.length?<div className={saleStyles.itemList}>{details.payments.map(p=><div className={saleStyles.item} key={p.lineId}><strong>{p.label??method[p.method]}</strong><span>{money(Number(p.amount)-Number(p.change))}</span></div>)}</div>:<p>Forma de pagamento não disponível.</p>}
            {saleReference?.totalAmount!=null?<p><strong>Total da venda no horário · {money(saleReference.totalAmount)}</strong></p>:null}
          </>:fiscalCandidate?.kind==="cancelled"||fiscalCandidate?.kind==="pending"?<>
            <h3>{fiscalCandidate.kind==="cancelled"?"Transação cancelada":"Transação pendente"}</h3>
            <p>Itens da tentativa no caixa, sem confirmação de compra.</p>
            {attempted?.length?<div className={saleStyles.itemList}>{attempted.map((i,n)=><div className={saleStyles.item} key={n}><strong>{i.name}</strong><span>{quantity(i.quantity)}</span></div>)}</div>:<p>Lista de produtos indisponível.</p>}
            <p>Pagamento não confirmado.</p>
          </>:<p>{review.state==="awaiting"?"Aguardando as vendas do dia.":"A associação da compra com a visita está em revisão."}</p>}
        </section>
        {human?<section className={saleStyles.panel} id="conferencia">
          <div className={saleStyles.sectionHeading}><h2>Conferência manual do período</h2></div>
          <HumanPeriodReview key={session.id+human.source+human.version} sessionId={session.id} part={segment?.number??1} value={human}/>
        </section>:null}
        {nav()}
      </section>
    </main>;
  }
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
          <p >{review?.state==="awaiting"?"A classificação depende do relatório diário que chega após as 00h01.": "A visita ainda aguarda conciliação individual. O resultado da venda no horário não comprova a quantidade levada por esta pessoa; ausência de correspondência não significa ausência de compra."}</p></section>:null}
        {pdv ? <PdvSessionEvidence organizationId={organization.id} sessionId={sessionId}
          cameraId={pdv.cameraId} zoneId={pdv.zoneId} branchId={pdv.branchId} terminalId={pdv.terminalId}
          storedResult={visualResult} reason={pdv.coverage.reason} gapCount={pdv.coverage.gaps.length} clips={pdv.clips} /> : null}

        {rubiSession ? <section className={saleStyles.panel} id="videos" aria-label="Conferência privada das duas câmeras">
          {segmentNav(n=>"/dashboard/sessions/"+encodeURIComponent(session.id)+"?parte="+n+"#videos")}
          <div className={saleStyles.sectionHeading}><div><h2>Vídeos do período</h2></div></div>
          {rubiSession.state==="available" ? <>
            <p>{formatMonitoringDateTime(new Date(rubiSession.startMs).toISOString(),session.timezone)} a {" "}
              {formatMonitoringDateTime(new Date(rubiSession.endMs).toISOString(),session.timezone)}</p>
            <p >{rubiSession.kind==="verified_visit"
              ? "Origem e intervalo do par verificados. O vínculo fiscal e as quantidades permanecem em revisão."
              : "Gravações aproximadas do período, para conferência. Os limites de entrada e saída e o sincronismo ainda não estão comprovados."}
              {" "}A falta de vínculo não comprova ausência de pagamento.</p>
            <PdvSaleMedia key={rubiSession.generalPath} period images={[]} posterUrl={null} videos={[
              {id:"geral",label:"Câmera Geral",url:rubiSession.generalPath},
              {id:"caixa",label:"Câmera Caixa",url:rubiSession.checkoutPath},
            ]}/>
          </> : <p >Os vídeos da Geral e do Caixa estão aguardando montagem ou conferência de disponibilidade. Esta situação não confirma compra ou falta de pagamento.</p>}
        </section> : null}

        {rubiObservations.length || rubiSession ? <section className={styles.timelineCard} aria-label="Observações da câmera Geral">
          <div className={styles.sectionHeading}><div><h2>Observações da câmera Geral</h2></div></div>
          <p >Trechos analisados localmente, em revisão. Não representam visitas completas, quantidades de produtos ou confirmação de pagamento.</p>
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

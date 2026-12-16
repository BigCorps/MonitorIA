import Link from "next/link";
import {commercialPreviewForOrganization} from "@/src/billing/preview-entitlements";
import {requireAuthenticatedUser} from "@/src/lib/auth";
import {loadDailyReport} from "@/src/daily-reports/data";
import {getDailyReportPreferences,getDailyReportHistory} from "@/src/daily-reports/preferences";
import {saveDailyReportPreferences,selectReportOrganization} from "./actions";
import {reportActionLinks,isReportDate} from "@/src/daily-reports/links";
import {addDaysToDateOnly} from "@/src/lib/event-search-data";
import {DashboardSidebar} from "../../dashboard-sidebar";
import styles from "../avisos.module.css";
import reportStyles from "./reports.module.css";
import {ProtectReport} from "./protect-report";
import {pdvSaleDetailHref} from "@/src/pdv-legal/sale-adjacent-navigation";
export const metadata={title:"Relatórios",robots:{index:false,follow:false,noarchive:true}};
export const dynamic="force-dynamic";
const scalar=(value:string|string[]|undefined)=>typeof value==="string"?value:undefined;
const dateLabel=(date:string)=>date.split("-").reverse().join("/");
export default async function ReportsPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 const user=await requireAuthenticatedUser(),raw=await searchParams;
 const scope={date:scalar(raw.date),site:scalar(raw.site),camera:scalar(raw.camera),org:scalar(raw.org),branch:scalar(raw.branch),terminal:scalar(raw.terminal)};
 const data=await loadDailyReport(scope).catch(()=>null);
 if(!data)return <main className="dashboard-shell"><section className="dashboard-content"><h1>Relatório indisponível</h1><p>Selecione a empresa correta em Avisos e tente novamente.</p>{scope.org&&/^[0-9a-f-]{36}$/i.test(scope.org)&&scope.date&&isReportDate(scope.date)?<form action={selectReportOrganization}><input type="hidden" name="org" value={scope.org}/><input type="hidden" name="date" value={scope.date}/><button type="submit" className="panel-secondary-action">Selecionar empresa do relatório</button></form>:null}<Link href="/dashboard/avisos">Voltar para Avisos</Link></section></main>;
 const {organization,day,report,sites,cameras,protect}=data;
 const separateReports=await commercialPreviewForOrganization(organization.id);
 const reportPath=separateReports?"/dashboard/relatorios":"/dashboard/avisos/relatorios";
 const [prefs,history]=await Promise.all([getDailyReportPreferences(organization.id).catch(()=>null),getDailyReportHistory(organization.id).catch(()=>[])]);
 const money=(cents:number|null)=>cents===null?"Indisponível":new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(cents/100);
 const clock=(iso:string|null)=>iso?new Intl.DateTimeFormat("pt-BR",{hour:"2-digit",minute:"2-digit",day:"2-digit",month:"2-digit",timeZone:day.timezone}).format(new Date(iso)):"Não confirmado";
 const link=(date:string)=>reportPath+"?"+new URLSearchParams({org:organization.id,date,...(scope.site?{site:scope.site}:{}),...(scope.camera?{camera:scope.camera}:{}),...(scope.branch?{branch:scope.branch}:{}),...(scope.terminal?{terminal:scope.terminal}:{})});
 const filterBindings=report?.bindings.filter(b=>(!scope.branch||b.branchCode===scope.branch)&&(!scope.terminal||b.terminalId===scope.terminal))??[];
 const uniqueCameraIds=[...new Set(filterBindings.map(b=>b.cameraId))];
 const actions=reportActionLinks(day.date,{siteId:scope.site,cameraId:scope.camera||((scope.branch||scope.terminal)&&uniqueCameraIds.length===1?uniqueCameraIds[0]:undefined),terminal:scope.terminal});
 const maxEvents=Math.max(1,...(report?.operational.hours.map(h=>h.events)??[]));
 const maxSales=Math.max(1,...(report?.fiscal?.hours.map(h=>h.records)??[]));
 return <main className="dashboard-shell">
  <DashboardSidebar organizationName={organization.name} userEmail={user.email} active={separateReports?"reports":"avisos"}/>
  <section className={`dashboard-content ${styles.avisosScope}`}>
   <header className="dashboard-header"><div><span className="dashboard-eyebrow">{separateReports?"RELATÓRIOS":"AVISOS"} · {organization.name}</span><h1>Relatórios diários</h1><p>Resumo dos registros disponíveis no dia {dateLabel(day.date)}.</p></div></header>
   <nav aria-label="Avisos e relatórios" className={styles.ruleActions}><Link href="/dashboard/avisos" className="panel-secondary-action">Avisos</Link><Link href={reportPath} aria-current="page" className="panel-secondary-action">Relatórios</Link></nav>
   <section className={styles.card}><form className={styles.formGrid} method="get">
    <input type="hidden" name="org" value={organization.id}/>
    <label className={styles.field}>Data<input type="date" name="date" defaultValue={day.date} required/></label>
    <label className={styles.field}>Estabelecimento<select name="site" defaultValue={scope.site??""}><option value="">Todos</option>{sites.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
    {cameras.length>0&&<label className={styles.field}>Câmera<select name="camera" defaultValue={scope.camera??""}><option value="">Todas</option>{cameras.filter(c=>!scope.site||c.site_id===scope.site).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
    {report?.bindings.length?<><label className={styles.field}>Filial PDV<select name="branch" defaultValue={scope.branch??""}><option value="">Todas</option>{[...new Set(report.bindings.map(b=>b.branchCode))].map(b=><option key={b} value={b}>{b}</option>)}</select></label><label className={styles.field}>Terminal PDV<select name="terminal" defaultValue={scope.terminal??""}><option value="">Todos</option>{[...new Map(report.bindings.filter(b=>!scope.branch||b.branchCode===scope.branch).map(b=>[b.terminalId,b])).values()].map(b=><option key={b.terminalId} value={b.terminalId}>{b.label}</option>)}</select></label></>:null}
    <button className="panel-secondary-action" type="submit">Consultar</button>
   </form><div className={styles.ruleActions}><Link href={link(addDaysToDateOnly(day.date,-1))}>Dia anterior</Link><Link href={link(addDaysToDateOnly(day.date,1))}>Dia seguinte</Link></div></section>
   {history.length?<section className={styles.card}><h2>Relatórios recentes</h2><div className={styles.ruleActions}>{history.map(r=><Link key={r.reference_date} href={link(r.reference_date)} aria-current={r.reference_date===day.date?"page":undefined} className="panel-secondary-action">{dateLabel(r.reference_date)}{r.completeness==="partial"?" · parcial":""}</Link>)}</div></section>:null}
   <section className={styles.card}><h2>Recebimento do relatório diário</h2><p>O relatório permanece disponível mesmo com as notificações desativadas. Fuso horário: {day.timezone}.</p>
    {prefs?<form action={saveDailyReportPreferences} className={styles.formGrid}>
     <input type="hidden" name="org" value={organization.id}/><input type="hidden" name="date" value={day.date}/>
     <label><input type="checkbox" name="enabled" defaultChecked={prefs.enabled}/> Receber push quando o relatório estiver pronto</label>
     <label className={styles.field}>Horário<input type="time" name="sendAt" defaultValue={prefs.sendAt} required/></label>
     <label><input type="checkbox" name="includeEmptyDays" defaultChecked={prefs.includeEmptyDays}/> Receber também em dias sem acontecimentos registrados</label>
     <button type="submit" className="panel-secondary-action">Salvar preferências</button>
    </form>:<p>Preferências temporariamente indisponíveis.</p>}
    {raw.saved==="1"?<p role="status">Preferências salvas.</p>:null}
   </section>
   <ProtectReport sites={protect.sites} failed={protect.failed}/>
   {!report?(protect.sites.length||protect.failed?null:<section className={styles.notice}>Não há dados autorizados disponíveis para esse dia e filtro.</section>):<>
    {report.conventionalCount>0?<section className={styles.card}><h2>Operação</h2><div className={styles.overview}>
      <article><span>Acontecimentos registrados</span><strong>{report.eventComplete?report.operational.totalEvents:"Indisponível"}</strong></article>
      <article><span>Câmeras convencionais no escopo</span><strong>{report.conventionalCount}</strong></article>
      <article><span>Avisos registrados no escopo</span><strong>{report.alertCount??"Indisponível"}</strong></article>
      <article><span>Fora do horário ou após fechamento</span><strong>{report.eventComplete?report.outside:"Indisponível"}</strong></article>
    </div>
    <h3>Acontecimentos por horário</h3><p>Contagem de registros, não de pessoas distintas. Sem registro não significa ausência de movimento.</p>
    {report.eventComplete?<div className={reportStyles.chart} aria-label="Acontecimentos por hora">{report.operational.hours.map(h=><div key={h.hour} className={reportStyles.hour} title={h.hour+"h · "+h.events+" registros · "+(report.observed[h.hour]?"observações em "+report.observed[h.hour]+" câmera(s)":"cobertura não comprovada")}><span>{h.events||"–"}</span><div className={reportStyles.track}><div className={reportStyles.bar} style={{height:(h.events/maxEvents*100)+"%"}}/></div><small>{String(h.hour).padStart(2,"0")}</small></div>)}</div>:<p>Não foi possível consolidar todos os registros.</p>}
    <p className={styles.resultNote}>Observações de imagem em {report.observed.filter(n=>n>0).length} das 24 faixas horárias. As amostras não comprovam monitoramento contínuo; ausência de eventos não significa ausência de movimento.</p></section>:null}
    <section className={styles.card}><h2>Abertura, fechamento e saúde das câmeras</h2><p>{report.reportCameraCount} câmeras no escopo. Avisos registrados: {report.alertCount??"indisponível"}.</p>
     {report.operatingSessions===null?<p>Horários indisponíveis.</p>:report.operatingSessions.length?<div className={styles.historyTable}><table><thead><tr><th>Estabelecimento</th><th>Abertura observada</th><th>Fechamento observado</th><th>Duração observada</th></tr></thead><tbody>
     {report.operatingSessions.map(s=><tr key={s.id}><td>{sites.find(site=>site.id===s.site_id)?.name??"Estabelecimento"}</td><td>{clock(s.opened_at)} {s.opening_precision?"("+s.opening_precision+")":""}</td><td>{clock(s.closed_at)} {s.closing_precision?"("+s.closing_precision+")":""}</td><td>{s.status==="closed"&&s.closed_at&&s.opened_at?Math.max(0,Math.round((Date.parse(s.closed_at)-Date.parse(s.opened_at))/60000))+" min (estimativa)":"Não confirmada"}</td></tr>)}</tbody></table></div>:<p>Nenhuma sessão de abertura ou fechamento confirmada nos registros disponíveis.</p>}
     <h3>Avisos recentes do dia</h3>{report.alertCount===null?<p>Consulta indisponível.</p>:report.alerts.length?<div className={styles.historyTable}><table><thead><tr><th>Câmera</th><th>Aviso</th><th>Horário</th></tr></thead><tbody>{report.alerts.map(a=><tr key={a.id}><td>{cameras.find(c=>c.id===a.camera_id)?.name??"Câmera"}</td><td>{a.title}</td><td>{clock(a.first_observed_at)}</td></tr>)}</tbody></table></div>:<p>Nenhum aviso de câmera registrado no escopo.</p>}
     <h3>Incidentes de saúde registrados</h3>{report.healthIncidents===null?<p>Consulta indisponível.</p>:report.healthIncidents.length?<div className={styles.historyTable}><table><thead><tr><th>Câmera</th><th>Incidente</th><th>Início</th><th>Resolução</th></tr></thead><tbody>{report.healthIncidents.map(i=><tr key={i.id}><td>{cameras.find(c=>c.id===i.camera_id)?.name??"Câmera"}</td><td>{i.title}</td><td>{clock(i.first_observed_at)}</td><td>{clock(i.resolved_at)}</td></tr>)}</tbody></table></div>:<p>Nenhum incidente registrado. Isso não comprova disponibilidade contínua.</p>}
    </section>
    {report.fiscalConfigured?<section className={styles.card}><h2>Vendas e análises</h2>
     {report.fiscalAvailable&&report.fiscal?<><p className={styles.resultNote}>{report.fiscal.sourceComplete?"Janela fiscal sincronizada e conciliada.":"Dados parciais: a completude da sincronização não foi confirmada."}</p><div className={styles.overview}>
       <article><span>Vendas encontradas</span><strong>{report.fiscal.totals.records}</strong></article>
       <article><span>Pagamento registrado, sem estorno</span><strong>{report.fiscal.totals.completed}</strong></article>
       <article><span>Receita registrada</span><strong>{money(report.fiscal.totals.revenueCents)}</strong></article>
       <article><span>Ticket médio</span><strong>{money(report.fiscal.totals.revenueCents===null||!report.fiscal.totals.completed?null:Math.round(report.fiscal.totals.revenueCents/report.fiscal.totals.completed))}</strong></article>
       <article><span>Cobertura da análise</span><strong>{report.fiscal.totals.analysisCoverage===null?"Indeterminada":(report.fiscal.totals.analysisCoverage*100).toFixed(1)+"%"}</strong></article>
       <article><span>Sem análise concluída</span><strong>{report.fiscal.totals.withoutAnalysis}</strong></article>
       <article><span>Fora dos critérios de análise</span><strong>{report.fiscal.totals.notEligible}</strong></article>
       <article><span>Com análise concluída</span><strong>{report.fiscal.totals.analyzed}</strong></article>
       <article><span>Pendentes</span><strong>{report.fiscal.totals.pending}</strong></article>
       <article><span>Falhas ou inconclusivas</span><strong>{report.fiscal.totals.failed}</strong></article>
       <article><span>Estado da análise não confirmado</span><strong>{report.fiscal.totals.unknown}</strong></article>
       <article><span>Possíveis inconsistências encontradas</span><strong>{report.fiscal.totals.possibleDifferences}</strong></article>
       <article><span>Cancelamento de item</span><strong>{report.fiscal.totals.partialCancellation}</strong></article>
       <article><span>Estorno total</span><strong>{report.fiscal.totals.reversed}</strong></article>
     </div><p>Possíveis inconsistências são estimativas para revisão, não comprovação de prejuízo.</p>
     {report.fiscalIntelligence&&(()=>{const intel=report.fiscalIntelligence;return <div>
      <h3>Inteligência comercial e operacional</h3><div className={styles.overview}>
       <article><span>Unidades registradas em vendas pagas</span><strong>{intel.units}</strong></article>
       <article><span>Horário de maior faturamento</span><strong>{intel.peak?String(intel.peak.hour).padStart(2,"0")+"h":"Sem vendas pagas"}</strong></article>
       <article><span>Tempo mediano entre abertura e pagamento</span><strong>{intel.medianSeconds===null?"Indisponível":Math.round(intel.medianSeconds)+" s"}</strong></article>
       <article><span>Vendas em intervalos simultâneos de caixas da mesma câmera</span><strong>{intel.overlap}</strong></article>
      </div><p className={styles.resultNote}>Tempo fiscal, não tempo de espera. Compras simultâneas não comprovam mistura de produtos. Amostra de duração: {intel.durationSamples} vendas.</p>
      {report.fiscalComparison&&<div><h3>Comparação com {dateLabel(report.fiscalComparison.date)}</h3><div className={styles.overview}>
       <article><span>Receita na semana anterior</span><strong>{money(report.fiscalComparison.revenueCents)}</strong></article>
       <article><span>Variação da receita</span><strong>{report.fiscalComparison.revenueCents>0?((intel.revenueCents/report.fiscalComparison.revenueCents-1)*100).toLocaleString("pt-BR",{maximumFractionDigits:1,signDisplay:"always"})+"%":"Sem base comparável"}</strong></article>
       <article><span>Vendas pagas na semana anterior</span><strong>{report.fiscalComparison.sales}</strong></article>
       <article><span>Variação de vendas</span><strong>{report.fiscalComparison.sales>0?((intel.sales/report.fiscalComparison.sales-1)*100).toLocaleString("pt-BR",{maximumFractionDigits:1,signDisplay:"always"})+"%":"Sem base comparável"}</strong></article>
      </div><p className={styles.resultNote}>Mesmo dia da semana e escopo fiscal, somente quando ambos os dias estão conciliados.</p></div>}
      {report.fiscalSupplementary&&<div><h3>Conferência inteligente · vendas sem estimativa de quantidade</h3>
       <div className={styles.overview}>
        <article><span>Movimentação parcialmente identificada</span><strong>{report.fiscalSupplementary.partial}</strong></article>
        <article><span>Revisão complementar recomendada</span><strong>{report.fiscalSupplementary.review}</strong></article>
        <article><span>Análise sem identificação de produtos</span><strong>{report.fiscalSupplementary.insufficient}</strong></article>
        <article><span>Evidência ou análise indisponível</span><strong>{report.fiscalSupplementary.unavailable}</strong></article>
       </div><p>Interpretação dos dados já armazenados, sem novas chamadas de IA. Não altera a contagem visual original.</p>
       {report.fiscalSupplementary.examples.length?<div className={styles.historyTable}><table><thead><tr><th>Horário</th><th>Parecer</th><th>Conferir</th></tr></thead><tbody>{report.fiscalSupplementary.examples.map(s=><tr key={s.key}><td>{clock(s.at)}</td><td><strong>{s.title}</strong><p>{s.summary}</p></td><td><Link href={pdvSaleDetailHref({key:s.key,receivedAt:s.at})}>Ver venda</Link></td></tr>)}</tbody></table></div>:null}</div>}
      {report.fiscalSceneContext&&<div><h3>Contexto das câmeras integradas</h3><div className={styles.overview}>
       <article><span>Acontecimentos visuais registrados</span><strong>{report.fiscalSceneContext.observations}</strong></article>
       <article><span>Fora dos intervalos de vídeos disponíveis das vendas do dia</span><strong>{report.fiscalSceneContext.outsideClipWindows}</strong></article>
       <article><span>Marcados para revisão</span><strong>{report.fiscalSceneContext.review}</strong></article>
       <article><span>Confiança registrada abaixo de 50%</span><strong>{report.fiscalSceneContext.lowConfidence}</strong></article>
      </div><p>Contexto geral da câmera; não comprova compra sem pagamento, perda, ausência de movimento ou associação a um caixa.</p></div>}
      <h3>Qualidade da conferência visual</h3>{intel.quality?<><div className={styles.overview}>
       <article><span>Quantidade visível coincidente</span><strong>{intel.quality.equal}</strong></article>
       <article><span>Mais itens visíveis</span><strong>{intel.quality.higher}</strong></article>
       <article><span>Menos itens visíveis</span><strong>{intel.quality.lower}</strong></article>
       <article><span>Contagem indisponível</span><strong>{intel.quality.unknown}</strong></article>
       <article><span>Análises com limitação</span><strong>{intel.quality.limited}</strong></article>
       <article><span>Possíveis diferenças com compras simultâneas</span><strong>{intel.reviewWithOverlap}</strong></article>
      </div><p className={styles.resultNote}>Contagens de vendas pagas com evidências disponíveis, não comprovação de perdas. O maior número de itens visíveis nas partes do vídeo não representa necessariamente todos os itens da compra.</p></>:null}
      <h3>Vendas para conferência</h3>
      {intel.reviewQueue.length?<div className={styles.historyTable}><table><thead><tr><th>Horário</th><th>Caixa</th><th>Vendidos</th><th>Estimativa visual</th><th>Motivo da conferência</th><th>Contexto</th><th>Vídeo</th></tr></thead><tbody>{intel.reviewQueue.map(s=><tr key={s.key}><td>{clock(s.at)}</td><td>{s.terminal}</td><td>{s.units}</td><td>{s.estimate??"Indisponível"}</td><td>{s.estimate===null?"Sem estimativa":s.estimate>s.units?"Produtos a mais — conferir":"Produtos a menos — possível limitação"}</td><td>{s.overlap?"Compra simultânea em outro caixa":"Sem simultaneidade fiscal registrada"}{s.cancelled?" · Item cancelado":""}</td><td><Link href={pdvSaleDetailHref({key:s.key,receivedAt:s.at})}>Conferir venda</Link></td></tr>)}</tbody></table></div>:<p>Nenhuma candidata pelo critério atual.</p>}
      <p className={styles.resultNote}>Até 12 vendas para conferência, priorizando produtos a mais e, dentro desse grupo, casos sem simultaneidade fiscal. Itens cancelados também merecem verificação. Não é acusação de perda. A ausência de simultaneidade fiscal não exclui sobreposição de vídeos.</p>
      <h3>Desempenho comercial por caixa</h3><div className={styles.historyTable}><table><thead><tr><th>Caixa</th><th>Vendas pagas</th><th>Unidades</th><th>Receita</th><th>Ticket médio</th></tr></thead><tbody>{intel.terminals.map(t=><tr key={JSON.stringify([t.branch,t.terminal])}><td>{report.bindings.find(b=>b.branchCode===t.branch&&b.terminalId===t.terminal)?.label??t.terminal}</td><td>{t.sales}</td><td>{t.units}</td><td>{money(t.revenueCents)}</td><td>{money(Math.round(t.revenueCents/t.sales))}</td></tr>)}</tbody></table></div>
     </div>})()}
     {report.fiscalProducts?<div><h3>Produtos mais vendidos</h3>
      {report.fiscalProducts.products.length?<div className={styles.historyTable}><table><thead><tr><th>Produto</th><th>Unidades pagas</th><th>Compras</th></tr></thead><tbody>{report.fiscalProducts.products.map((p,i)=><tr key={i}><td>{p.name}</td><td>{p.units}</td><td>{p.receipts}</td></tr>)}</tbody></table></div>:<p>Nenhum produto vendido no escopo.</p>}
      <h3>Produtos comprados juntos</h3>{report.fiscalProducts.pairs.length?<ul>{report.fiscalProducts.pairs.map((p,i)=><li key={i}>{p.names.join(" + ")} · {p.receipts} compras</li>)}</ul>:<p>Nenhuma combinação repetida no período.</p>}
      <p className={styles.resultNote}>Histórico de compras, não estoque atual. Utilize como apoio à reposição e exposição de produtos.</p></div>:<p className={styles.resultNote}>Ranking indisponível: não foi possível conciliar todos os itens fiscais no escopo.</p>}
     <h3>Vendas por horário</h3><div className={reportStyles.chart} aria-label="Vendas por hora">{report.fiscal.hours.map(h=><div key={h.hour} className={reportStyles.hour} title={h.hour+"h · "+h.records+" vendas encontradas"}><span>{h.records||"–"}</span><div className={reportStyles.track}><div className={reportStyles.bar} style={{height:(h.records/maxSales*100)+"%"}}/></div><small>{String(h.hour).padStart(2,"0")}</small></div>)}</div>
     {([{key:"possibleDifferences",label:"Possíveis inconsistências por horário"},{key:"withoutAnalysis",label:"Vendas sem análise concluída por horário"},{key:"revenueCents",label:"Valor fiscal por horário"}] as const).map(metric=>{const hours=report.fiscal!.hours;const peak=Math.max(1,...hours.map(h=>h[metric.key]??0));return <div key={metric.key}><h3>{metric.label}</h3><div className={reportStyles.chart} aria-label={metric.label}>{hours.map(h=><div key={h.hour} className={reportStyles.hour} title={String(h.hour).padStart(2,"0")+"h · "+(metric.key==="revenueCents"?money(h[metric.key]):h[metric.key]??"Indisponível")}><span>{metric.key==="revenueCents"?(h[metric.key]===null?"–":(h[metric.key]!/100).toFixed(0)):h[metric.key]||"–"}</span><div className={reportStyles.track}><div className={reportStyles.bar} style={{height:((h[metric.key]??0)/peak*100)+"%"}}/></div><small>{String(h.hour).padStart(2,"0")}</small></div>)}</div></div>})}
     <h3>Por filial</h3><div className={styles.historyTable}><table><thead><tr><th>Filial</th><th>Vendas</th><th>Analisadas</th><th>Sem análise concluída</th><th>Possíveis inconsistências</th></tr></thead><tbody>{report.fiscal.branches.map(b=><tr key={b.branch}><td>{b.branch}</td><td>{b.records}</td><td>{b.analyzed}</td><td>{b.withoutAnalysis}</td><td>{b.possibleDifferences}</td></tr>)}</tbody></table></div><h3>Por terminal</h3><div className={styles.historyTable}><table><thead><tr><th>Filial</th><th>Terminal</th><th>Vendas</th><th>Analisadas</th><th>Sem análise concluída</th><th>Possíveis inconsistências</th></tr></thead><tbody>{report.fiscal.terminals.map(t=><tr key={JSON.stringify([t.branch,t.terminal])}><td>{t.branch}</td><td>{report.bindings.find(b=>b.branchCode===t.branch&&b.terminalId===t.terminal)?.label??t.terminal}</td><td>{t.records}</td><td>{t.analyzed}</td><td>{t.withoutAnalysis}</td><td>{t.possibleDifferences}</td></tr>)}</tbody></table></div></>:<p>Os registros fiscais não estão disponíveis no escopo autorizado.</p>}
    </section>:null}
    <section className={styles.card}><p className={styles.resultNote}>Consultado em {new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:day.timezone}).format(new Date(report.lastUpdated))}</p><div className={styles.ruleActions}><Link href={actions.events} className="panel-secondary-action">Ver acontecimentos do dia</Link><Link href={actions.search} className="panel-secondary-action">Investigar com Pesquisa IA</Link></div></section>
   </>}
  </section></main>;
}

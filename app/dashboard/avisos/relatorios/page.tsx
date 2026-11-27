import Link from "next/link";
import {requireAuthenticatedUser} from "@/src/lib/auth";
import {loadDailyReport} from "@/src/daily-reports/data";
import {reportActionLinks} from "@/src/daily-reports/links";
import {addDaysToDateOnly} from "@/src/lib/event-search-data";
import {DashboardSidebar} from "../../dashboard-sidebar";
import styles from "../avisos.module.css";
import reportStyles from "./reports.module.css";
export const metadata={title:"Relatórios",robots:{index:false,follow:false,noarchive:true}};
export const dynamic="force-dynamic";
const scalar=(value:string|string[]|undefined)=>typeof value==="string"?value:undefined;
const dateLabel=(date:string)=>date.split("-").reverse().join("/");
export default async function ReportsPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 const user=await requireAuthenticatedUser(),raw=await searchParams;
 const scope={date:scalar(raw.date),site:scalar(raw.site),camera:scalar(raw.camera),org:scalar(raw.org)};
 const data=await loadDailyReport(scope).catch(()=>null);
 if(!data)return <main className="dashboard-shell"><section className="dashboard-content"><h1>Relatório indisponível</h1><p>Selecione a empresa correta em Avisos e tente novamente.</p><Link href="/dashboard/avisos">Voltar para Avisos</Link></section></main>;
 const {organization,day,report,sites,cameras}=data;
 const link=(date:string)=>"/dashboard/avisos/relatorios?"+new URLSearchParams({org:organization.id,date,...(scope.site?{site:scope.site}:{}),...(scope.camera?{camera:scope.camera}:{})});
 const actions=reportActionLinks(day.date,{siteId:scope.site,cameraId:scope.camera});
 const maxEvents=Math.max(1,...(report?.operational.hours.map(h=>h.events)??[]));
 const maxSales=Math.max(1,...(report?.fiscal?.hours.map(h=>h.records)??[]));
 return <main className="dashboard-shell">
  <DashboardSidebar organizationName={organization.name} userEmail={user.email} active="avisos"/>
  <section className={`dashboard-content ${styles.avisosScope}`}>
   <header className="dashboard-header"><div><span className="dashboard-eyebrow">AVISOS · {organization.name}</span><h1>Relatórios diários</h1><p>Resumo dos registros disponíveis no dia {dateLabel(day.date)}.</p></div></header>
   <nav aria-label="Avisos e relatórios" className={styles.ruleActions}><Link href="/dashboard/avisos" className="panel-secondary-action">Avisos</Link><Link href="/dashboard/avisos/relatorios" aria-current="page" className="panel-secondary-action">Relatórios</Link></nav>
   <section className={styles.card}><form className={styles.formGrid} method="get">
    <input type="hidden" name="org" value={organization.id}/>
    <label className={styles.field}>Data<input type="date" name="date" defaultValue={day.date} required/></label>
    <label className={styles.field}>Estabelecimento<select name="site" defaultValue={scope.site??""}><option value="">Todos</option>{sites.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
    <label className={styles.field}>Câmera<select name="camera" defaultValue={scope.camera??""}><option value="">Todas</option>{cameras.filter(c=>!scope.site||c.site_id===scope.site).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    <button className="panel-secondary-action" type="submit">Consultar</button>
   </form><div className={styles.ruleActions}><Link href={link(addDaysToDateOnly(day.date,-1))}>Dia anterior</Link><Link href={link(addDaysToDateOnly(day.date,1))}>Dia seguinte</Link></div></section>
   {!report?<section className={styles.notice}>Não há dados autorizados disponíveis para esse dia e filtro.</section>:<>
    {report.conventionalCount>0?<section className={styles.card}><h2>Operação</h2><div className={styles.overview}>
      <article><span>Acontecimentos registrados</span><strong>{report.eventComplete?report.operational.totalEvents:"Indisponível"}</strong></article>
      <article><span>Câmeras no escopo</span><strong>{report.conventionalCount}</strong></article>
      <article><span>Fora do horário ou após fechamento</span><strong>{report.eventComplete?report.outside:"Indisponível"}</strong></article>
    </div>
    <h3>Acontecimentos por horário</h3><p>Contagem de registros, não de pessoas distintas. Sem registro não significa ausência de movimento.</p>
    {report.eventComplete?<div className={reportStyles.chart} aria-label="Acontecimentos por hora">{report.operational.hours.map(h=><div key={h.hour} className={reportStyles.hour} title={h.hour+"h · "+h.events+" registros · cobertura não comprovada"}><span>{h.events||"–"}</span><div className={reportStyles.track}><div className={reportStyles.bar} style={{height:(h.events/maxEvents*100)+"%"}}/></div><small>{String(h.hour).padStart(2,"0")}</small></div>)}</div>:<p>Não foi possível consolidar todos os registros.</p>}
    <p className={styles.hint}>Cobertura contínua ainda não comprovada pelos dados disponíveis.</p></section>:null}
    {report.fiscalConfigured?<section className={styles.card}><h2>Vendas e análises</h2>
     {report.fiscalAvailable&&report.fiscal?<><p className={styles.hint}>Dados parciais: a completude da sincronização não foi confirmada.</p><div className={styles.overview}>
       <article><span>Vendas encontradas</span><strong>{report.fiscal.totals.records}</strong></article>
       <article><span>Pagamento registrado, sem estorno</span><strong>{report.fiscal.totals.completed}</strong></article>
       <article><span>Com análise concluída</span><strong>{report.fiscal.totals.analyzed}</strong></article>
       <article><span>Pendentes</span><strong>{report.fiscal.totals.pending}</strong></article>
       <article><span>Falhas ou inconclusivas</span><strong>{report.fiscal.totals.failed}</strong></article>
       <article><span>Estado da análise não confirmado</span><strong>{report.fiscal.totals.unknown}</strong></article>
       <article><span>Possíveis inconsistências encontradas</span><strong>{report.fiscal.totals.possibleDifferences}</strong></article>
       <article><span>Cancelamento de item</span><strong>{report.fiscal.totals.partialCancellation}</strong></article>
       <article><span>Estorno total</span><strong>{report.fiscal.totals.reversed}</strong></article>
     </div><p>Possíveis inconsistências são estimativas para revisão, não comprovação de prejuízo.</p>
     <h3>Vendas por horário</h3><div className={reportStyles.chart} aria-label="Vendas por hora">{report.fiscal.hours.map(h=><div key={h.hour} className={reportStyles.hour} title={h.hour+"h · "+h.records+" vendas encontradas"}><span>{h.records||"–"}</span><div className={reportStyles.track}><div className={reportStyles.bar} style={{height:(h.records/maxSales*100)+"%"}}/></div><small>{String(h.hour).padStart(2,"0")}</small></div>)}</div>
     <h3>Por filial</h3><div className={styles.historyTable}><table><thead><tr><th>Filial</th><th>Vendas</th><th>Analisadas</th><th>Sem análise concluída</th><th>Possíveis inconsistências</th></tr></thead><tbody>{report.fiscal.branches.map(b=><tr key={b.branch}><td>{b.branch}</td><td>{b.records}</td><td>{b.analyzed}</td><td>{b.withoutAnalysis}</td><td>{b.possibleDifferences}</td></tr>)}</tbody></table></div></>:<p>Os registros fiscais não estão disponíveis no escopo autorizado.</p>}
    </section>:null}
    <section className={styles.card}><p className={styles.hint}>Consultado em {new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:day.timezone}).format(new Date(report.lastUpdated))}</p><div className={styles.ruleActions}><Link href={actions.events} className="panel-secondary-action">Ver acontecimentos do dia</Link><Link href={actions.search} className="panel-secondary-action">Investigar com Pesquisa IA</Link></div></section>
   </>}
  </section></main>;
}

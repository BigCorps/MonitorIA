import Link from "next/link";
import {loadRubiDailyReview,RUBI_ZONE} from "@/src/pdv-legal/rubi-daily-review-service";
import {candidateTitles} from "@/src/pdv-legal/rubi-daily-review";
import {paginationWindow} from "@/src/lib/pagination";
import {formatMonitoringDateTime,formatMonitoringDuration} from "@/src/lib/monitoring-display";
import eventStyles from "../events/events.module.css";
import disclosure from "../events/mobile-disclosure.module.css";
import chartStyles from "../avisos/relatorios/reports.module.css";
import reportStyles from "../avisos/avisos.module.css";
import styles from "./sessions.module.css";
import saleStyles from "../events/pdv-sale/sale-details.module.css";
const dateLabel=(v:string)=>v.split("-").reverse().join("/");
const hourOf=(v:string)=>Number(new Intl.DateTimeFormat("en-US",{timeZone:RUBI_ZONE,hour:"2-digit",hourCycle:"h23"}).format(new Date(v)));
const options=[["all","Todos"],["sale","Venda no horário"],["cancelled","Cancelamento no horário"],["pending","Transação pendente"],["unmatched","Sem correspondência no horário"],["ambiguous","Vínculo em revisão"]];
const href=(day:string,kind:string,hour:string,page=1)=>"/dashboard/sessions?"+new URLSearchParams({day,review:kind,...(hour?{hour}:{}),page:String(page)});
export async function RubiDailyPeriods({principal,org,query}:{principal:string;org:string;query:Record<string,string|string[]|undefined>}){
 const scalar=(key:string)=>typeof query[key]==="string"?query[key] as string:"";
 const data=await loadRubiDailyReview(principal,org,scalar("day"));
 if(!data)return <section className={saleStyles.panel}><h2>Conferência fiscal indisponível</h2><p>Não foi possível consultar o relatório diário. Tente novamente.</p></section>;
 const day=data.day??"",kind=options.some(x=>x[0]===scalar("review"))?scalar("review"):"all";
 const hour=/^(?:[01]?\d|2[0-3])$/.test(scalar("hour"))?String(Number(scalar("hour"))):"";
 const hasReport=data.state==="report";
 const rows=hasReport?data.rows:[];
 const counts=Array.from({length:24},(_,h)=>rows.filter(w=>hourOf(w.started_at)===h).length);
 const peak=Math.max(1,...counts);
 const filtered=hasReport?rows.filter(w=>(kind==="all"||data.candidates.get(w.id)?.kind===kind)&&(!hour||hourOf(w.started_at)===Number(hour))):[];
 const limit=20,totalPages=Math.max(1,Math.ceil(filtered.length/limit)),page=Math.min(totalPages,Math.max(1,Number.parseInt(scalar("page"),10)||1));
 const numbered=paginationWindow(page,totalPages,5);
 return <>
  {hasReport?<section className={reportStyles.card} style={{padding:"12px 16px",minWidth:0}}>
   <div className={eventStyles.chartHeader}><div className={eventStyles.chartHeading}><h2 style={{fontSize:16,margin:"0 0 4px"}}>Períodos observados por horário</h2><p style={{fontSize:12,margin:0}}>Relatório de {dateLabel(day)} · do horário mais recente ao mais antigo</p></div>
   <Link href="/dashboard/events?stream=sales" className="panel-secondary-action">Ver vendas</Link></div>
   <div className={chartStyles.chart} style={{gridTemplateColumns:"repeat(24,minmax(30px,1fr))",padding:"4px 0 6px"}} aria-label="Períodos observados por hora" tabIndex={0}>
    {counts.map((_,i)=>23-i).map(h=><Link key={h} href={href(day,kind,String(h))} prefetch={false} scroll={false} className={chartStyles.hour} aria-current={hour!==""&&Number(hour)===h?"true":undefined} style={{color:"inherit",textDecoration:"none"}} title={h+"h · "+counts[h]+" períodos"}><span>{counts[h]}</span><div className={chartStyles.track} style={{height:56}}><div className={chartStyles.bar} style={{height:(counts[h]/peak*100)+"%"}}/></div><small>{String(h).padStart(2,"0")}h</small></Link>)}
   </div><p style={{fontSize:12,margin:"4px 0"}}>Períodos observados, não quantidade de clientes ou compras.</p>
  </section>:null}
  {hasReport?<section className={saleStyles.panel} aria-label="Resumo do relatório fiscal">
   <div className={saleStyles.sectionHeading}><div><h2>Relatório diário de {dateLabel(day)}</h2></div></div>
   <div className={styles.summaryGrid}>
    {[["Vendas registradas",data.counts.sales],["Pelo aplicativo",data.counts.app],["Transações canceladas",data.counts.cancelled],["Pendentes",data.counts.pending]].map(([label,n])=><div className={styles.summaryMetric} key={label}><span>{label}</span><strong>{n}</strong></div>)}
   </div>
   <p className={saleStyles.caution}>Relatório recebido. O vínculo entre cada visita e a transação ainda requer conferência das evidências. O horário informado pelo sistema não comprova o pagamento nem a retirada de produtos. {!data.complete?"Consulta parcial; nenhuma correspondência conclusiva.":""}</p>
  </section>:<section className={saleStyles.panel}><h2>Aguardando relatório diário</h2><p>{day?"Nenhum relatório disponível para "+dateLabel(day)+". ":""}A captura continua normalmente. A conferência fiscal aparece após a importação do relatório do dia (exportado às 00h01).</p>{data.lastDay?<Link href={href(data.lastDay,"all","")} className="panel-secondary-action">Ver último relatório recebido</Link>:null}</section>}
  <details open className={disclosure.disclosure+" "+disclosure.filterDisclosure}>
   <summary className={disclosure.summary}><span className={disclosure.summaryCopy}><span>FILTROS</span><strong>{day?dateLabel(day):"Relatório diário"}</strong><small>{hour?hour+"h · ":""}{options.find(x=>x[0]===kind)?.[1]}</small></span><span className={disclosure.chevron} aria-hidden="true">⌄</span></summary>
   <div className={disclosure.content}><form className={eventStyles.filters+" "+disclosure.filterForm} method="get">
    <label><span>Data do relatório</span><input type="date" name="day" defaultValue={day} max={data.lastDay??undefined}/></label>
    <label><span>Situação para conferência</span><select name="review" defaultValue={kind}>{options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
    {hour?<Link href={href(day,kind,"")} className="panel-secondary-action">Limpar horário</Link>:null}
    <button type="submit">Aplicar filtros</button>
   </form></div>
  </details>
  {hasReport?<><div className={styles.resultHeading}><div><span>RESULTADOS</span><h2>{filtered.length} períodos para conferência</h2></div><small>Página {page} de {totalPages}</small></div>
   <div className={styles.list}>{filtered.slice((page-1)*limit,page*limit).map(w=>{
    const candidate=data.candidates.get(w.id);
    return <Link key={w.id} href={"/dashboard/sessions/"+w.id} className={styles.card+" "+styles.dailyReviewCard} prefetch={false}>
     <div className={styles.cardBody}><div className={styles.cardHeading}><div><span>Rubi · Geral e Caixa</span><h2>{candidateTitles[candidate?.kind??"ambiguous"]}</h2></div><time>{formatMonitoringDateTime(w.started_at,RUBI_ZONE)}</time></div>
      <p>{formatMonitoringDateTime(w.started_at,RUBI_ZONE)} até {formatMonitoringDateTime(w.ended_at,RUBI_ZONE)} · {formatMonitoringDuration(Math.max(0,(Date.parse(w.ended_at)-Date.parse(w.started_at))/1000))}</p>
      <div className={styles.meta}><span>Conciliação em revisão</span><span>{w.chapter_count} registros visuais</span><span>Ver evidências</span></div>
     </div></Link>;
   })}</div>{!filtered.length?<section className={styles.empty}><h2>Nenhum período corresponde aos filtros</h2></section>:null}
   <nav className={eventStyles.pagination} aria-label="Paginação dos períodos">
    {page>1?<Link className={eventStyles.paginationDirection} href={href(day,kind,hour,page-1)}>← Anterior</Link>:<span className={eventStyles.paginationDirectionDisabled}>← Anterior</span>}
    <div className={eventStyles.paginationPages}>{numbered.hasPreviousBlock?<Link href={href(day,kind,hour,numbered.previousBlockPage)}>…</Link>:null}{numbered.pages.map(n=><Link key={n} aria-current={n===page?"page":undefined} href={href(day,kind,hour,n)}>{n}</Link>)}{numbered.hasNextBlock?<Link href={href(day,kind,hour,numbered.nextBlockPage)}>…</Link>:null}</div>
    {page<totalPages?<Link className={eventStyles.paginationDirection} href={href(day,kind,hour,page+1)}>Próxima →</Link>:<span className={eventStyles.paginationDirectionDisabled}>Próxima →</span>}
   </nav>
  </>:null}
 </>;
}

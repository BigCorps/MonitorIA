import Link from "next/link";
import {loadRubiDailyReview,RUBI_ZONE} from "@/src/pdv-legal/rubi-daily-review-service";
import {peopleByHour,periodCategory,periodCategoryTitles} from "@/src/pdv-legal/rubi-daily-review";
import {paginationWindow} from "@/src/lib/pagination";
import {formatMonitoringDateTime,formatMonitoringDuration} from "@/src/lib/monitoring-display";
import eventStyles from "../events/events.module.css";
import {EventThumbnailImage} from "../events/event-thumbnail";
import chartStyles from "../avisos/relatorios/reports.module.css";
import reportStyles from "../avisos/avisos.module.css";
import styles from "./sessions.module.css";
import saleStyles from "../events/pdv-sale/sale-details.module.css";
const dateLabel=(v:string)=>v.split("-").reverse().join("/");
const hourOf=(v:string)=>Number(new Intl.DateTimeFormat("en-US",{timeZone:RUBI_ZONE,hour:"2-digit",hourCycle:"h23"}).format(new Date(v)));
const options=[["all","Todos"],["compatible","Estimativa compatível na venda"],["difference","Possível divergência na venda"],
 ["cancelled","Cancelamentos"],["visual","Situações adversas · revisão visual"],["pending","Transações pendentes"],
 ["review","Vendas em conferência"],["unmatched","Visitas sem vínculo identificado"],["ambiguous","Vínculo fiscal em revisão"]];
const href=(day:string,kind:string,hour:string,page=1)=>"/dashboard/sessions?"+new URLSearchParams({day,review:kind,...(hour?{hour}:{}),page:String(page)});
export async function RubiDailyPeriods({principal,org,query}:{principal:string;org:string;query:Record<string,string|string[]|undefined>}){
 const scalar=(key:string)=>typeof query[key]==="string"?query[key] as string:"";
 const data=await loadRubiDailyReview(principal,org,scalar("day"));
 if(!data)return <section className={saleStyles.panel}><h2>Conferência fiscal indisponível</h2><p>Não foi possível consultar o relatório diário. Tente novamente.</p></section>;
 const day=data.day??"",kind=options.some(x=>x[0]===scalar("review"))?scalar("review"):"all";
 const hour=/^(?:[01]?\d|2[0-3])$/.test(scalar("hour"))?String(Number(scalar("hour"))):"";
 const hasReport=data.state==="report";
 const rows=hasReport?data.rows:[];
 const mediaGeometry=hasReport?data.mediaGeometry[data.cameraId]:undefined;
 const counts=peopleByHour(rows,hourOf);
 const peak=Math.max(1,...counts.map(h=>h.people));
 const visible=hasReport?rows.map(w=>{
  const candidate=data.candidates.get(w.id),sale=candidate?.factId?data.saleReferences.get(candidate.factId):undefined;
  const visual=data.visualReviews.get(w.id);
  return {w,candidate,sale,visual,category:periodCategory(candidate,sale,!!visual)};
 }):[];
 const filtered=visible.filter(({w,category})=>(kind==="all"||category===kind)&&(!hour||hourOf(w.started_at)===Number(hour)));
 const limit=20,totalPages=Math.max(1,Math.ceil(filtered.length/limit)),page=Math.min(totalPages,Math.max(1,Number.parseInt(scalar("page"),10)||1));
 const numbered=paginationWindow(page,totalPages,5);
 return <>
  {hasReport?<section className={reportStyles.card} style={{padding:"12px 16px",minWidth:0}}>
   <div className={eventStyles.chartHeader}><div className={eventStyles.chartHeading}><h2 style={{fontSize:16,margin:"0 0 4px"}}>Pessoas observadas por horário</h2><p style={{fontSize:12,margin:0}}>Relatório de {dateLabel(day)} · do horário mais recente ao mais antigo</p></div>
   <Link href="/dashboard/events?stream=sales" className="panel-secondary-action">Ver vendas</Link></div>
   <div className={chartStyles.chart} style={{gridTemplateColumns:"repeat(24,minmax(30px,1fr))",padding:"4px 0 6px"}} aria-label="Estimativa de presenças observadas pela câmera Geral por hora" tabIndex={0}>
    {counts.map((_,i)=>23-i).map(h=><Link key={h} href={href(day,kind,String(h))} prefetch={false} scroll={false} className={chartStyles.hour} aria-current={hour!==""&&Number(hour)===h?"true":undefined} style={{color:"inherit",textDecoration:"none"}} title={h+"h · "+counts[h].people+" presenças estimadas"+(counts[h].unknown?" · "+counts[h].unknown+" períodos sem contagem":"")}><span>{counts[h].unknown?(counts[h].people?counts[h].people+"+":"—"):counts[h].people}</span><div className={chartStyles.track} style={{height:56}}><div className={chartStyles.bar} style={{height:(counts[h].people/peak*100)+"%"}}/></div><small>{String(h).padStart(2,"0")}h</small></Link>)}
   </div><p style={{fontSize:12,margin:"4px 0"}}>Estimativa pela Geral, com a soma das estimativas por período agrupadas pelo horário de início. Não representa pessoas únicas; “—” indica contagem indisponível e “+” indica contagem parcial. {!data.complete?"Consulta parcial.":""}</p>
  </section>:null}
  {hasReport?<section className={saleStyles.panel} aria-label="Resumo do relatório fiscal">
   <div className={saleStyles.sectionHeading}><div><h2>Relatório diário de {dateLabel(day)}</h2></div></div>
   <div className={styles.summaryGrid}>
    {[["Vendas registradas",data.counts.sales],["Pelo aplicativo",data.counts.app],["Transações canceladas",data.counts.cancelled],["Pendentes",data.counts.pending]].map(([label,n])=><div className={styles.summaryMetric} key={label}><span>{label}</span><strong>{n}</strong></div>)}
   </div>
   <p className={saleStyles.caution}>Relatório recebido. As análises das vendas são referências para a conferência das visitas; vínculos individuais ainda não confirmados permanecem em revisão. {!data.complete?"Consulta parcial; nenhuma correspondência conclusiva.":""}</p>
  </section>:<section className={saleStyles.panel}><h2>Aguardando relatório diário</h2><p>{day?"Nenhum relatório disponível para "+dateLabel(day)+". ":""}A captura continua normalmente. A conferência fiscal aparece após a importação do relatório do dia (exportado às 00h01).</p>{data.lastDay?<Link href={href(data.lastDay,"all","")} className="panel-secondary-action">Ver último relatório recebido</Link>:null}</section>}
  <details className={styles.rubiFilters}>
   <summary className={styles.rubiFilterSummary}><span><small>FILTROS</small><strong>{day?dateLabel(day):"Relatório diário"}</strong><span>{hour?hour+"h · ":""}{options.find(x=>x[0]===kind)?.[1]}</span></span><span className={styles.rubiFilterChevron} aria-hidden="true">⌄</span></summary>
   <form className={eventStyles.filters+" "+styles.rubiFilterForm} method="get">
    <label><span>Data do relatório</span><input type="date" name="day" defaultValue={day} max={data.lastDay??undefined}/></label>
    <label><span>Situação para conferência</span><select name="review" defaultValue={kind}>{options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
    <label><span>Horário</span><select name="hour" defaultValue={hour}><option value="">Todos os horários</option>{Array.from({length:24},(_,h)=><option key={h} value={h}>{String(h).padStart(2,"0")}h</option>)}</select></label>
    <button type="submit">Aplicar filtros</button>
   </form>
  </details>
  {hasReport?<><div className={styles.resultHeading}><div><span>RESULTADOS</span><h2>{filtered.length} períodos para conferência</h2></div><small>Página {page} de {totalPages}</small></div>
   <div className={styles.list}>{filtered.slice((page-1)*limit,page*limit).map(({w,candidate,sale,visual,category})=>{
    const n=w.probable_people_count;
    const title=periodCategoryTitles[category];
    return <Link key={w.id} href={"/dashboard/sessions/"+w.id} className={styles.card} prefetch={false}>
     <div className={styles.thumbnail}>{w.thumbnail_asset_id?<EventThumbnailImage assetId={w.thumbnail_asset_id} mediaGeometry={mediaGeometry} fallbackClassName={styles.fallbackLogo}/>:<img className={styles.fallbackLogo} src="/favicon.svg" alt=""/>}</div>
     <div className={styles.cardBody}><div className={styles.cardHeading}><div><span>Rubi · Geral e Caixa</span><h2>{title}</h2></div><time>{formatMonitoringDateTime(w.started_at,RUBI_ZONE)}</time></div>
      {visual?<p>{visual}</p>:null}
      {sale?<><p><strong>Venda no horário: {sale.title}.</strong> {sale.summary}</p>
      <div className={styles.meta}>{sale.sold!==null?<span>Vendidos: {sale.sold}</span>:null}{sale.found!==null?<span>Encontrados na venda: {sale.found}</span>:null}{sale.itemCancellation?<span>Cancelados no caixa: {sale.cancelledUnits}</span>:null}</div></>:candidate?.kind==="cancelled"?<p>O relatório registra uma transação cancelada neste intervalo. Confira a devolução ou retirada nas gravações.</p>:candidate?.kind==="pending"?<p>O relatório registra uma transação pendente neste intervalo. A situação da visita ainda não está concluída.</p>:candidate?.kind==="sale"?<p>Há uma venda no intervalo. A conferência visual da venda ainda está indisponível ou em processamento.</p>:candidate?.kind==="unmatched"?<p>Não foi localizada uma transação de caixa no intervalo. Compras pelo aplicativo e retirada de produtos precisam de conferência; não indica ausência de compra.</p>:<p>Não foi possível associar uma transação com segurança. Confira a movimentação do período.</p>}
      <p className={styles.rubiReviewNote}>Visita: conciliação individual em revisão. {sale?"Resultado acima refere-se à venda, não à visita.":""}</p>
      <div className={styles.meta}><span data-state={category}>Em conferência</span><span>{typeof n==="number"&&n>0?"≈ "+n+(n===1?" pessoa":" pessoas"):"Pessoas: não estimado"}</span><span>{formatMonitoringDuration(Math.max(0,(Date.parse(w.ended_at)-Date.parse(w.started_at))/1000))}</span><span>{w.chapter_count} registros visuais</span><span>Ver evidências</span></div>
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

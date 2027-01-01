import {RubiRescueBrowser} from "./rubi-rescue";
import {loadRubiRescues} from "./rubi-rescue-action";
import {RubiContextEvidence} from "./rubi-context-evidence";
import {loadReviewContext} from "@/src/pdv-legal/rubi-continuity-service";
import Link from "next/link";
import {periodPartCount,periodReviewAnchor} from "@/src/pdv-legal/rubi-period-review";
import {loadRubiDailyReview,rubiDailyScope,RUBI_ZONE} from "@/src/pdv-legal/rubi-daily-review-service";
import {peopleByHour,periodTitle,periodDescription,periodSelection,periodRows,periodHref,hourOf,reviewOptions,fiscalOptions,PERIOD_PAGE_SIZE,dailyPeriodOrdinals,periodSummaryMetrics} from "@/src/pdv-legal/rubi-daily-review";
import {paginationWindow} from "@/src/lib/pagination";
import {formatMonitoringDateTime,formatMonitoringDuration} from "@/src/lib/monitoring-display";
import eventStyles from "../events/events.module.css";
import {PeriodCard} from "./period-card";
import {loadRubiPeriodCardMedia} from "@/src/pdv-legal/rubi-period-card-media";
import chartStyles from "../avisos/relatorios/reports.module.css";
import reportStyles from "../avisos/avisos.module.css";
import styles from "./sessions.module.css";
import saleStyles from "../events/pdv-sale/sale-details.module.css";
const dateLabel=(v:string)=>v.split("-").reverse().join("/");
export async function RubiDailyPeriods({principal,org,query}:{principal:string;org:string;query:Record<string,string|string[]|undefined>}){
 const scalar=(key:string)=>typeof query[key]==="string"?query[key] as string:"";
 const data=await loadRubiDailyReview(principal,org,scalar("day"));
 if(!data)return <section className={saleStyles.panel}><h2>Conferência fiscal indisponível</h2><p>Não foi possível consultar o relatório diário. Tente novamente.</p></section>;
 const day=data.day??"",selection=periodSelection(day,query);
 const {review:kind,hour,fiscal}=selection;
 const hasReport=data.state==="report";
 const rows=hasReport?data.rows:[];
 const mediaGeometry=hasReport?data.mediaGeometry[data.cameraId]:undefined;
 const counts=peopleByHour(rows,hourOf);
 const peak=Math.max(1,...counts.map(h=>h.people));
 const filtered=hasReport?periodRows(data,selection):[];
 const showOutside=hasReport&&["all","cancelled","needs_review"].includes(kind)&&["all","cancelled"].includes(fiscal);
 const outside=showOutside?data.unplacedCancellations.filter(at=>!hour||hourOf(at)===Number(hour)):[];
 const clock=new Intl.DateTimeFormat("pt-BR",{timeZone:RUBI_ZONE,hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
 const limit=PERIOD_PAGE_SIZE,totalPages=Math.max(1,Math.ceil(filtered.length/limit)),page=Math.min(totalPages,selection.page);
 const href=(nextPage=1,nextHour=hour)=>periodHref({...selection,page:nextPage,hour:nextHour});
 const numbered=paginationWindow(page,totalPages,5);
 const pageRows=filtered.slice((page-1)*limit,page*limit);
 const gaps=hasReport&&page===1&&["all","needs_review","review"].includes(kind)&&["all","sale"].includes(fiscal)
  ?data.missingCheckout.filter(s=>!hour||hourOf(s.at)===Number(hour)):[];
 const focus=gaps.map(s=>({a:Date.parse(s.at),b:Date.parse(s.at)}));
 const [previews,context]=await Promise.all([
  loadRubiPeriodCardMedia(principal,org,pageRows.map(row=>row.w)),
  loadReviewContext(principal,org,day,focus.slice(0,20)),
 ]);
 const bindings=gaps.length?rubiDailyScope(org)?.config.bindings:undefined;
 const neighbour=(id:string,last=false)=>{
  const row=last?rows.find(w=>w.id===id):undefined;
  const anchor=bindings&&row&&hasReport?periodReviewAnchor({...row,organization_id:org,
   site_id:bindings.siteId,camera_id:data.cameraId,session_type:row.session_type??""},bindings,data.cameraId,Date.now(),true):null;
  const part=anchor?periodPartCount(anchor):1;
  return periodHref({day,review:"all",fiscal:"all",hour:"",page:1},id)+(part>1?"&parte="+part:"")+"#videos";
 };
 const ordinals=dailyPeriodOrdinals(rows);
 return <>
  {hasReport?<section className={reportStyles.card} style={{padding:"12px 16px",minWidth:0}}>
   <div className={eventStyles.chartHeader}><div className={eventStyles.chartHeading}><h2 style={{fontSize:16,margin:"0 0 4px"}}>Pessoas observadas por horário</h2><p style={{fontSize:12,margin:0}}>{dateLabel(day)} · do horário mais recente ao mais antigo</p></div>
   <Link href="/dashboard/events?stream=sales" className="panel-secondary-action">Ver vendas</Link></div>
   <div className={chartStyles.chart} style={{gridTemplateColumns:"repeat(24,minmax(30px,1fr))",padding:"4px 0 6px"}} aria-label="Estimativa de presenças observadas pela câmera Geral por hora" tabIndex={0}>
    {counts.map((_,i)=>23-i).map(h=><Link key={h} href={href(1,String(h))} prefetch={false} scroll={false} className={chartStyles.hour} aria-current={hour!==""&&Number(hour)===h?"true":undefined} style={{color:"inherit",textDecoration:"none"}} title={h+"h · "+counts[h].people+" presenças estimadas"+(counts[h].unknown?" · "+counts[h].unknown+" períodos sem contagem":"")}><span>{counts[h].unknown?(counts[h].people?counts[h].people+"+":"—"):counts[h].people}</span><div className={chartStyles.track} style={{height:56}}><div className={chartStyles.bar} style={{height:(counts[h].people/peak*100)+"%"}}/></div><small>{String(h).padStart(2,"0")}h</small></Link>)}
   </div><p style={{fontSize:12,margin:"4px 0"}}>Pessoas estimadas por horário de início. {!data.complete?"Contagem parcial.":""}</p>
  </section>:null}
  {!hasReport?<section className={saleStyles.panel}><h2>Aguardando as vendas do dia</h2><p>Os vídeos continuam sendo registrados. As vendas chegam após as 00h01.</p>{data.lastDay?<Link href={periodHref({day:data.lastDay,review:"all",fiscal:"all",hour:"",page:1})} className="panel-secondary-action">Ver último dia disponível</Link>:null}</section>:null}
  <details className={styles.rubiFilters}>
   <summary className={styles.rubiFilterSummary}><span><small>FILTROS</small><strong>{day?dateLabel(day):"Relatório diário"}</strong><span>{hour?hour+"h · ":""}{reviewOptions.find(x=>x[0]===kind)?.[1]}</span></span><span className={styles.rubiFilterChevron} aria-hidden="true">⌄</span></summary>
   <form className={eventStyles.filters+" "+styles.rubiFilterForm} method="get">
    <label><span>Data</span><input type="date" name="day" defaultValue={day} max={data.lastDay??undefined}/></label>
    <label><span>Conferência visual</span><select name="review" defaultValue={kind}>{reviewOptions.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
    <label><span>Situação da venda</span><select name="fiscal" defaultValue={fiscal}>{fiscalOptions.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
    <label><span>Horário</span><select name="hour" defaultValue={hour}><option value="">Todos os horários</option>{Array.from({length:24},(_,h)=><option key={h} value={h}>{String(h).padStart(2,"0")}h</option>)}</select></label>
    <button type="submit">Aplicar filtros</button><Link className="panel-secondary-action" href={periodHref({day,review:"all",fiscal:"all",hour:"",page:1})}>Limpar filtros</Link>
   </form>
  </details>
  {hasReport&&day==="2026-12-31"?<section className={saleStyles.panel}>
   <RubiRescueBrowser loadAction={loadRubiRescues}/>
  </section>:null}
  {hasReport?<><div className={styles.resultHeading}><div><span>RESULTADOS</span><h2>{filtered.length} períodos para conferência</h2></div><small>Página {page} de {totalPages}</small></div>
   {gaps.length?<details className={saleStyles.panel}>
    <summary style={{cursor:"pointer"}}><strong>{gaps.length===1?"1 venda do caixa":gaps.length+" vendas do caixa"} fora dos períodos</strong></summary>
    <p>Confira os acontecimentos próximos. O horário sozinho não vincula a compra a uma visita.</p>
    {gaps.map((g,i)=><div key={g.at+i} style={{paddingBlock:10}}>
     <div style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:12}}>
      <strong>{clock.format(focus[i].a)}</strong>
      {g.before?<Link prefetch={false} href={neighbour(g.before,true)}>Período anterior</Link>:null}
      {g.after?<Link prefetch={false} href={neighbour(g.after)}>Período seguinte</Link>:null}
     </div>
     {i<20?<RubiContextEvidence rows={context?.[i]??null} focus={focus[i]}/>:<p>Filtre pelo horário para consultar as imagens.</p>}
    </div>)}
   </details>:null}
   {outside.length>0&&page===1?<details>
    <summary>{outside.length===1?"1 transação cancelada no caixa":outside.length+" transações canceladas no caixa"} sem período correspondente inteiramente dentro deste dia</summary>
    <p>Horários das transações no relatório do caixa. A visita precisa ser identificada.</p>
    <p>{outside.map(at=>clock.format(Date.parse(at))).join(" · ")}</p>
   </details>:null}
   <div className={styles.list}>{pageRows.map(({w,candidate,sale,visual,category})=>{
    const n=w.probable_people_count,pair=previews.get(w.id);
    return <PeriodCard key={w.id} href={periodHref({...selection,page},w.id)}
     title={periodTitle(category)} identity={"Período #"+ordinals.get(w.id)} location="Rubi"
     time={formatMonitoringDateTime(w.started_at,RUBI_ZONE)} description={periodDescription(candidate,sale,visual)} state={category}
     metrics={[...periodSummaryMetrics(sale),typeof n==="number"&&n>0?"≈ "+n+(n===1?" pessoa":" pessoas"):"Pessoas: não estimado",
      formatMonitoringDuration(Math.max(0,(Date.parse(w.ended_at)-Date.parse(w.started_at))/1000)), "Revisar visita"]}
     cameras={[
      {id:"general",name:"Geral",assetId:w.thumbnail_asset_id,previewPath:pair?.generalPath,geometry:mediaGeometry},
      {id:"checkout",name:"Caixa",assetId:pair?.checkoutAssetId,previewOnError:true,previewPath:pair?.checkoutPath,geometry:hasReport?data.mediaGeometry[data.checkoutCameraId]:undefined}
     ]}/>; 
   })}</div>{!filtered.length?<section className={styles.empty}><h2>Nenhum período corresponde aos filtros</h2></section>:null}
   <nav className={eventStyles.pagination} aria-label="Paginação dos períodos">
    {page>1?<Link className={eventStyles.paginationDirection} href={href(page-1)}>← Anterior</Link>:<span className={eventStyles.paginationDirectionDisabled}>← Anterior</span>}
    <div className={eventStyles.paginationPages}>{numbered.hasPreviousBlock?<Link href={href(numbered.previousBlockPage)}>…</Link>:null}{numbered.pages.map(n=><Link key={n} aria-current={n===page?"page":undefined} href={href(n)}>{n}</Link>)}{numbered.hasNextBlock?<Link href={href(numbered.nextBlockPage)}>…</Link>:null}</div>
    {page<totalPages?<Link className={eventStyles.paginationDirection} href={href(page+1)}>Próxima →</Link>:<span className={eventStyles.paginationDirectionDisabled}>Próxima →</span>}
   </nav>
  </>:null}
 </>;
}

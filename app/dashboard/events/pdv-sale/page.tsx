import Link from "next/link";
import {notFound,redirect} from "next/navigation";
import {requireAuthenticatedUser} from "@/src/lib/auth";
import {loadRecentModuleSales} from "@/src/lib/pdv-module-sales-data";
import {localMonitoringSale} from "@/src/pdv/local-monitoring-sale";
import {getOrganizationCameras,getCurrentOrganization} from "@/src/lib/dashboard-data";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadPdvMonitoringSales} from "@/src/pdv-legal/monitoring-sales";
import {loadAdjacentPdvSales,pdvSaleDetailHref} from "@/src/pdv-legal/sale-adjacent-navigation";
import {fiscalSaleEventDisplay} from "@/src/pdv-legal/fiscal-event-display";
import {loadPdvSaleVisualEvidence,pdvSaleFrameHref} from "@/src/pdv-legal/sale-visual-evidence";
import {formatMonitoringDateTime,formatMonitoringDuration} from "@/src/lib/monitoring-display";
import {DashboardSidebar} from "../../dashboard-sidebar";
import {DashboardSectionTabs} from "../../dashboard-section-tabs";
import {PdvSaleMedia,type PdvMediaFrame,type PdvMediaClip} from "./sale-media";
import styles from "./sale-details.module.css";

export const metadata={title:"Acontecimento fiscal · PDV"};
export const dynamic="force-dynamic";
type SearchParams=Promise<Record<string,string|string[]|undefined>>;
const scalar=(v:string|string[]|undefined)=>typeof v==="string"?v:"";
const fmt=(v:string)=>formatMonitoringDateTime(v,"America/Sao_Paulo");
const money=(v:string|number)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(Number(v));
const paymentLabel={cash:"Dinheiro",pix:"Pix",debit:"Cartão de débito",credit:"Cartão de crédito",other:"Outro",unknown:"Forma não identificada"} as const;
const units=(v:number)=>new Intl.NumberFormat("pt-BR",{maximumFractionDigits:3}).format(v);

function SaleNavigationBar({navigation}:{
 navigation:{previous?:Awaited<ReturnType<typeof loadAdjacentPdvSales>>["previous"]|null;next?:Awaited<ReturnType<typeof loadAdjacentPdvSales>>["next"]|null};
}){
 const label=(sale:NonNullable<typeof navigation.previous>)=>
  `${fmt(sale.receivedAt)} · ${sale.zoneName??"Caixa "+sale.terminalId}`;
 return <nav className={styles.saleNavigation} aria-label="Navegar entre vendas desta câmera">
  {navigation.previous?
   <Link href={pdvSaleDetailHref(navigation.previous)} prefetch={false} className={styles.saleNavLink}>
    <span>← Acontecimento anterior</span><strong>{label(navigation.previous)}</strong>
   </Link>:
   <span className={styles.saleNavDisabled} aria-disabled="true">← Acontecimento anterior</span>}
  <Link className={styles.saleNavBack} href="/dashboard/events">Ver todos os acontecimentos</Link>
  {navigation.next?
   <Link href={pdvSaleDetailHref(navigation.next)} prefetch={false}
    className={`${styles.saleNavLink} ${styles.saleNavNext}`}>
    <span>Próximo acontecimento →</span><strong>{label(navigation.next)}</strong>
   </Link>:
   <span className={`${styles.saleNavDisabled} ${styles.saleNavNext}`} aria-disabled="true">
    Próximo acontecimento →
   </span>}
 </nav>;
}

export default async function FiscalEventPage({searchParams}:{searchParams:SearchParams}){
 const user=await requireAuthenticatedUser();
 const org=await getCurrentOrganization(user.id);
 if(!org)redirect("/onboarding");
 const params=await searchParams,key=scalar(params.key),at=scalar(params.at);
 const timestamp=Date.parse(at);
 if(key.length>500||!key||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(at)||
    !Number.isFinite(timestamp)||timestamp>Date.now()+60000)notFound();
 // The fiscal receipt is identified from an authorized bounded snapshot,
 // never by directly trusting organization or sale ID in the query string.
 const snapshot=await loadPdvMonitoringSales({
  organizationId:org.id,fromIso:new Date(timestamp-120000).toISOString(),
  toIso:new Date(timestamp+120001).toISOString(),
 });
 const localKey=/^syndata:[a-f0-9-]{36}:\d{1,120}$/i.test(key);
 const localCameras=localKey?await getOrganizationCameras(org.id):[];
 const local=localKey?await loadRecentModuleSales({organizationId:org.id,cameraIds:localCameras.map(c=>c.id),from:new Date(timestamp-120000).toISOString(),to:new Date(timestamp+120001).toISOString()}):{sales:[]};
 const localSales=local.sales.flatMap(s=>{const item=localMonitoringSale(s,localCameras.find(c=>c.id===s.cameraId)?.name??"Câmera");return item?[item]:[];});
 const sale=(localKey?localSales:snapshot.connected?snapshot.sales:[]).find(item=>item.key===key&&Math.abs(Date.parse(item.receivedAt)-timestamp)<1000);
 if(!sale)notFound();
 const fields=sale.key.split(":").map(decodeURIComponent);
 if(!sale.localReceipt&&(fields.length!==4||fields[0]!==org.id||fields[1]!==sale.branchCode||
    fields[2]!==sale.terminalId||!fields[3]||fields[3].length>200))notFound();

 const [itemsResult,visualMap,navigation]=await Promise.all([
  sale.localReceipt?Promise.resolve({data:[],error:null}):createAdminClient().from("pdv_legal_sale_items")
   .select("product_code,product_name,sale_reference,quantity,is_cancelled,moved_at,cancelled_at")
   .eq("organization_id",org.id).eq("branch_code",sale.branchCode)
   .eq("terminal_id",sale.terminalId).eq("sale_id",fields[3])
   .order("line_position",{ascending:true}).limit(251),
  loadPdvSaleVisualEvidence({organizationId:org.id,sales:sale.localReceipt?[sale]:snapshot.sales}),
  loadAdjacentPdvSales({organizationId:org.id,current:sale}),
 ]);
 const items=itemsResult.error||!itemsResult.data?null:itemsResult.data.slice(0,250);
 const truncated=Boolean(itemsResult.data&&itemsResult.data.length>250);
 const fiscal=fiscalSaleEventDisplay(sale);
 const visual=visualMap.get(sale.key);
 const imageList=visual?.images??[];
 const labels=imageList.length===3?["Início","Momento intermediário","Fim"]:
  imageList.length===2?["Início","Fim"]:["Capa da gravação"];
 const images:PdvMediaFrame[]=imageList.map((frame,index)=>({
  id:frame.saleClipId??(frame.sessionId+"-"+frame.evidenceId),
  url:pdvSaleFrameHref(frame),
  label:labels[index]??("Imagem "+(index+1)),
 }));
 const videos:PdvMediaClip[]=(visual?.videos??[]).map((video,index,list)=>{
  const url=video.saleClipId?"/api/pdv/sale-clips/"+video.saleClipId:
   "/api/storage-assets/"+video.assetId;
  return {
   id:video.saleClipId??video.assetId,
   url,
   downloadUrl:url+"?download=1",
   label:list.length>1?"Vídeo da venda · trecho "+(index+1)+" de "+list.length:"Vídeo do atendimento",
  };
 });
 const duration=sale.openedAt?
  Math.max(0,Math.round((Date.parse(sale.receivedAt)-Date.parse(sale.openedAt))/1000)):null;
 const total=sale.totalAmount===null?"Não informado":
  new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(sale.totalAmount);

 return <main className="dashboard-shell">
  <DashboardSidebar organizationName={org.name} userEmail={user.email} active="events"/>
  <section className="dashboard-content">
   <header className="dashboard-header">
    <div>
     <span className="dashboard-eyebrow">ACONTECIMENTO · {sale.cameraName.toUpperCase()} · PDV CONECTADO</span>
     <h1>{fiscal.headline}</h1>
     <p>{fmt(sale.receivedAt)}{duration!==null?" · "+formatMonitoringDuration(duration):""}</p>
    </div>
    <Link href="/dashboard/events" className="back-link">← Voltar aos acontecimentos</Link>
   </header>

   <DashboardSectionTabs group="monitoring"/>
   <SaleNavigationBar navigation={navigation}/>

   <section className={styles.hero} aria-label="Resumo da venda">
    <div className={styles.heroTitle}>
     <span>RESUMO · VENDA FISCAL</span>
     <h2>{fiscal.headline}</h2>
     <p>{fiscal.summary}</p>
     <div className={styles.tags}>
      <span>{sale.zoneName??"Caixa "+sale.terminalId}</span>
      <span>Filial {sale.branchCode}</span>
      <span>{fiscal.status}</span>
     </div>
    </div>
    <div className={styles.stats}>
     <div><span>{sale.hasPaymentRecord===true&&!sale.isReversed?"Produtos efetivamente vendidos":"Produtos registrados no caixa"}</span><strong>{units(sale.registeredUnits)}</strong></div>
     <div><span>Produtos cancelados</span><strong>{units(sale.cancelledUnits)}</strong></div>
     <div><span>Valor informado</span><strong>{total}</strong></div>
     {visual?.localPreview?<><div><span>1ª contagem preliminar</span><strong>{visual.localPreview.first??"Não determinada"}</strong></div><div><span>2ª contagem preliminar</span><strong>{visual.localPreview.second??"Não determinada"}</strong></div></>:<div><span>Estimativa visual de produtos</span><strong>{(visual?.comparison?.possibleItems??visual?.simultaneousVisibleItems??0)>0?(visual?.comparison?.possibleItems??visual?.simultaneousVisibleItems):sale.localReceipt?"Não determinada":"Sem contagem"}</strong></div>}
     <div><span>Vídeo</span><strong>{videos.length?"Sim":visual?.videoStatus==="incomplete"?"Incompleto":"Pendente"}</strong></div>
    </div>
   </section>

   <section className={styles.panel} aria-label="Comparação do PDV com a IA">
    <div className={styles.sectionHeading}>
     <div><span>CONFERÊNCIA AUTOMÁTICA · ESTIMATIVA</span><h2>{visual?.localPreview?"Conferência preliminar":visual?.comparison?.title??"Conferência ainda não disponível"}</h2></div>
    </div>
    {visual?.analysisMode?<p><strong>Área analisada:</strong> {visual.analysisMode==="shared"?"Dois balcões (conferência compartilhada)":"Balcão individual"}.</p>:null}
    {visual?.reviewDirection?<p className={styles.caution}><strong>{visual.reviewDirection==="more"?"Mais produtos observados do que vendidos: confira se todos foram registrados.":"Menos produtos observados do que vendidos: a câmera pode não ter visto todos os itens."}</strong> A diferença não comprova perda.</p>:null}
    {visual?.localPreview?<div className={styles.analysisDetail}><p>{visual.localPreview.description}</p>{visual.localPreview.luna?<p><strong>Conferência complementar:</strong> primeira estimativa: {visual.localPreview.luna.first??"não determinada"}; produtos simultaneamente visíveis: {visual.localPreview.luna.second??"não determinada"}. Esta revisão usa as mesmas imagens da venda, não substitui a segunda contagem independente.</p>:null}{visual.localPreview.needsReview?<p className={styles.caution}>Confira o vídeo antes de concluir. As diferenças nas estimativas não comprovam perda.</p>:null}</div>:<p>{visual?.comparison?.summary??"Aguardando a análise das imagens da venda."}</p>}
    {visual?.pilotCounts?<div className={styles.analysisDetail}>
     <p><strong>1ª contagem (estimativa visual):</strong> {visual.pilotCounts.first}.</p>
     <p><strong>2ª contagem (independente):</strong> {visual.pilotCounts.second}.</p>
     {visual.pilotCounts.partial?<p className={styles.caution}>Análise parcial: não use os valores observados como total da venda.</p>:null}
     {visual.pilotCounts.segments?.length?<details>
      <summary>Ver contagens por trecho</summary>
      {visual.pilotCounts.segments.map(p=><p key={p.partIndex}><strong>Trecho {p.partIndex+1}:</strong> 1ª: {p.first} · 2ª: {p.second}.</p>)}
      <p className={styles.footnote}>O mesmo produto pode reaparecer em trechos diferentes. Os números não são somados.</p>
     </details>:null}
    </div>:null}
    {visual?.counterReviewDescription?<p>{visual.counterReviewDescription}</p>:visual?.simultaneousVisibleItems!=null?<p><strong>Evidência simultânea: {visual.simultaneousVisibleItems} produto(s) simultaneamente visível(is) no balcão.</strong> O número é o maior observado em quadros corroborados, não uma soma dos vídeos nem confirmação de entrega.</p>:null}
    {visual?.comparison?.recommendVideo?<p className={styles.caution}>As quantidades podem estar incompletas. Veja o vídeo para esclarecer, antes de considerar uma divergência real.</p>:
     <p className={styles.footnote}>A contagem por trajetórias e a estimativa de produtos simultaneamente visíveis são independentes. Nenhuma comprova entrega.</p>}
   </section>

   <section className={styles.panel} aria-label="Registros visuais da venda">
    <div className={styles.sectionHeading}>
     <div><span>REGISTROS VISUAIS</span><h2>Imagens e vídeo</h2></div>
     <small>{images.length} imagem(ns) · {videos.length?"vídeo disponível":"vídeo ainda não disponível"}</small>
    </div>
    <PdvSaleMedia images={images} videos={videos} mediaGeometry={visual?.mediaGeometry}
      posterUrl={visual?.image?pdvSaleFrameHref(visual.image):null}/>
    {!videos.length?<p className={styles.footnote}>{visual?.videoStatus==="incomplete"
      ?"A gravação desta venda não ficou completa. O registro fiscal continua preservado."
      :"O vídeo desta venda está sendo preparado. Acompanhe esta página para consultar a gravação."}</p>:null}
    {visual?.shared?<p className={styles.caution}>
     Este registro contém imagens de um período compartilhado por outras vendas do mesmo caixa.
     Confira o horário e a gravação antes de relacionar movimentos ao cupom.
    </p>:null}
   </section>

   {visual?.supplementary?<section className={styles.panel} aria-label="Conferência inteligente">
    <div className={styles.sectionHeading}><div><span>CONFERÊNCIA INTELIGENTE · DADOS EXISTENTES</span><h2>{visual.supplementary.title}</h2></div></div>
    <p>{visual.supplementary.summary}</p>
    <p className={styles.footnote}>Parecer complementar gerado por regras sobre a análise armazenada, sem reanalisar as imagens. A análise original permanece abaixo.</p>
   </section>:null}
   {visual?.productContext?.length?<section className={styles.panel} aria-label="Contexto dos produtos">
    <div className={styles.sectionHeading}><div><span>COMPARAÇÃO POR TIPO · SEM NOVA CONTAGEM</span><h2>Possíveis correspondências de produtos</h2></div></div>
    <p>A câmera sugeriu os tipos físicos abaixo. Os nomes são candidatos encontrados no cupom, não identificações confirmadas pela imagem.</p>
    <div className={styles.itemList}>{visual.productContext.map(entry=><div key={entry.kind} className={styles.item}>
      <strong>Tipo sugerido: {entry.label}</strong>
      <span>{entry.candidates.length?"Possíveis nomes no cupom: "+entry.candidates.join(" · "):"Nenhum nome compatível pelas regras de classificação disponíveis."}</span>
    </div>)}</div>
    <p className={styles.footnote}>Uma correspondência de tipo não confirma marca, quantidade, SKU, pagamento ou entrega. A ausência de candidato não comprova produto não registrado. Os tipos não são somados nem modificam as duas contagens.</p>
   </section>:null}
   <section className={styles.panel} aria-label="Interpretação da IA">
    <div className={styles.sectionHeading}>
     <div><span>ANÁLISE VISUAL</span><h2>O que a IA interpretou</h2></div>
     <small>{visual?.localPreview?visual.localPreview.status==="pending"?"Análise em preparação":visual.localPreview.status==="inconclusive"?"Análise preliminar inconclusiva":"Análise preliminar concluída":visual?.status==="analyzed"?"Análise concluída":visual?.status==="inconclusive"?"Análise inconclusiva":"Aguardando análise"}</small>
    </div>
    <div className={styles.analysis}>
     <h3>Descrição dos movimentos observados</h3>
     <p>{visual?.counterReviewDescription??"A descrição abaixo corresponde às observações originais das imagens da venda."}</p>
     {visual?.excludedObjects?.length?<div className={styles.analysisDetail}><h4>Objetos não comerciais desconsiderados</h4><p>{visual.excludedObjects.join(", ")}. Não incluídos na estimativa de mercadorias.</p></div>:null}
     {sale.localReceipt&&visual?.status==="analyzed"&&!(visual.comparison?.possibleItems&&visual.comparison.possibleItems>0)?<p className={styles.caution}>Quantidade visual não determinada. Isso não significa que nenhum produto passou pelo caixa. Confira a visibilidade dos produtos no balcão e o vídeo antes de concluir.</p>:null}
     {visual?.localPreview?<div className={styles.analysisDetail}><h4>Explicação da IA</h4><p>{visual.localPreview.description}</p></div>:visual?.description?<div className={styles.analysisDetail}>
      <h4>Explicação detalhada da IA</h4><p><strong>Observações da análise original:</strong> {visual.description}</p>
     </div>:null}
     {visual?.movements.length?<div className={styles.analysisDetail}>
      <h4>Movimentos identificados ({visual.movements.length})</h4>
      <ul>{visual.movements.map((movement,index)=><li key={index}>{movement}</li>)}</ul>
     </div>:null}
    </div>
    <p className={styles.caution}>
     A IA interpreta amostras do vídeo, não identifica os produtos do cupom com precisão
     certificada e não comprova que as unidades foram entregues. Confira a gravação
     completa antes de concluir uma divergência.
    </p>
   </section>

   <section className={styles.panel} aria-label="Dados fiscais da venda">
    <div className={styles.sectionHeading}>
     <div><span>DADOS DO CAIXA</span><h2>Registro do {sale.localReceipt?"PDV":"PDV Legal"}</h2></div>
    </div>
    <dl className={styles.facts}>
     <div><dt>Caixa</dt><dd>{sale.zoneName?`${sale.zoneName} · ${sale.terminalId}`:sale.terminalId}</dd></div>
     <div><dt>Filial</dt><dd>{sale.branchCode}</dd></div>
     <div><dt>Registro recebido</dt><dd>{fmt(sale.receivedAt)}</dd></div>
     {sale.openedAt?<div><dt>Abertura fiscal</dt><dd>{fmt(sale.openedAt)}</dd></div>:null}
     <div><dt>Situação</dt><dd>{fiscal.status}</dd></div>
     <div><dt>Unidades registradas</dt><dd>{units(sale.registeredUnits)}</dd></div>
     <div><dt>Unidades canceladas</dt><dd>{units(sale.cancelledUnits)}</dd></div>
     <div><dt>Valor informado</dt><dd>{total}</dd></div>
    </dl>
   </section>

   {sale.localReceipt?<section className={styles.panel} aria-label="Pagamento">
    <h2>Formas de pagamento</h2>
    {sale.fiscalDetails?.payments?<div className={styles.itemList}>{sale.fiscalDetails.payments.map(p=><div className={styles.item} key={p.lineId}>
     <strong>{p.method==="other"||p.method==="unknown"?p.label||paymentLabel[p.method]:paymentLabel[p.method]}</strong>
     <span>{money(Number(p.amount)-Number(p.change))}</span>
     {Number(p.change)>0?<small>Recebido: {money(p.amount)} · Troco: {money(p.change)}</small>:null}
     {Number(p.discount)>0?<small>Desconto informado: {money(p.discount)}</small>:null}
    </div>)}</div>:<p>Detalhes do pagamento ainda não disponíveis.</p>}
    {sale.isReversed?<p>Venda cancelada. Os pagamentos acima representam o registro original, não comprovam estorno.</p>:null}
   </section>:null}
   <section className={styles.panel} aria-label="Itens do cupom">
    <h2>Itens informados pelo caixa</h2>
    {sale.localReceipt&&sale.fiscalDetails?.items?<div className={styles.itemList}>
      {sale.fiscalDetails.items.map(i=><div className={styles.item} key={i.lineId}>
       <strong>{i.name}</strong><small>Código: {i.productCode}</small>
       <span>{units(Number(i.quantity))} {i.unit} · {money(i.totalAmount)}</span>
       <small>Unitário: {money(i.unitPrice)}{Number(i.discount)>0?" · Desconto: "+money(i.discount):""}</small>
       {i.recordedAt?<small>Registrado: {fmt(i.recordedAt)}</small>:null}
       {Number(i.cancelledQuantity)>0?<span>Cancelado: {units(Number(i.cancelledQuantity))} {i.unit}{i.cancelledAt?" · "+fmt(i.cancelledAt):""}</span>:<span>Registro fiscal</span>}
      </div>)}
     </div>:sale.localReceipt&&items?.length===0?<><dl className={styles.facts}>
     <div><dt>Quantidade informada pela Syndata</dt><dd>{units(sale.registeredUnits)} unidade(s)</dd></div>
     <div><dt>Quantidade cancelada informada</dt><dd>{units(sale.cancelledUnits)} unidade(s)</dd></div>
     <div><dt>Valor do cupom</dt><dd>{total}</dd></div>
    </dl><p className={styles.footnote}>Os totais fiscais estão disponíveis. Os detalhes dos produtos ainda não foram recebidos.</p></>:items===null?<p>Não foi possível consultar os itens neste momento. O registro fiscal permanece preservado.</p>:
     items.length===0?<p>Não há itens detalhados disponíveis neste cupom.</p>:
     <div className={styles.itemList}>
      {items.map((item,index)=><div className={styles.item} key={index}>
       <strong>{item.product_name||item.sale_reference||item.product_code||`Item ${index+1}`}</strong>
        {item.product_name&&(item.sale_reference||item.product_code)?<small>Código: {item.sale_reference||item.product_code}</small>:null}
       <span>{Number.isFinite(Number(item.quantity))?`${units(Number(item.quantity))} unidade(s)`:"Quantidade não informada"}</span>
       <span>{item.is_cancelled?"Item cancelado":"Registro fiscal"}</span>
      </div>)}
     </div>}
    {truncated?<p>Lista limitada a 250 itens; consulte o PDV para o histórico completo.</p>:null}
   </section>
   <SaleNavigationBar navigation={navigation}/>
  </section>
 </main>;
}

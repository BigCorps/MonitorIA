import {addDaysToDateOnly,dateOnlyToIso} from "../lib/event-search-data";
import {summarizePdvOperations,overlappingFiscalSales} from "../pdv-legal/operational-intelligence";
import {loadPdvMonitoringSales,type PdvMonitoringSnapshot,type PdvMonitoringSale} from "../pdv-legal/monitoring-sales";
import {scanPresentationPage,type PresentationPage} from "../pdv-legal/presentation-review-page";
import {saleCustomerPresentation} from "../pdv-legal/sale-customer-presentation";
import type {PdvSaleVisualInfo} from "../pdv-legal/sale-visual-evidence";

/** Read-only fiscal answers are separate from camera event planning. Never
 * interpret camera event counts as fiscal sales, cancellations or differences.
 * The existing monitoring loader enforces pilot, terminal, camera, subscription
 * and customer visibility gates before any fiscal result can be returned.
 */
export type PdvQuestionKind="cancelled"|"differences"|"reviews"|"estimate_reviews"|"sales"|"units"|"revenue"|"products"|"operations"|"comparison"|"quality";
const normalize=(value:string)=>value.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
export function classifyPdvQuestion(message:string,previous:PdvQuestionKind|null=null):PdvQuestionKind|null {
 const q=normalize(message).replace(/\s+/g," ").trim();
 const fiscal=/\b(vendas?|pdv|caixas?|faturamento|ticket|produtos?|cupons?)\b/.test(q);
 if(/\b(?:revisar estimativa|revisao (?:da |de )?estimativas?|estimativas? (?:a |para )?revisar)\b/.test(q))return "estimate_reviews";
 if(fiscal&&/\b(?:precis\w* de revisao|para revisao|nao verificad\w*|vendas? (?:a|para) revisar)\b/.test(q))return "reviews";
 if(fiscal&&/\b(sem analise|analise inconclusiva|sem estimativa|conferencia inteligente|qualidade da analise|movimentacoes sem vendas|movimentacao sem venda|evidencia insuficiente)\b/.test(q))return "quality";
 if(fiscal&&/\b(compar\w*|aument\w*|diminu\w*|cresceu|caiu|variacao)\b/.test(q)&&/\b(semana|7 dias|dia anterior)\b/.test(q))return "comparison";
 if(/\b(cancelad\w*|cancelament\w*|estornad\w*|estorn\w*|revertid\w*)\b/.test(q)&&
   !/\b(assinatura|plano|agendamento|camera|cameras|alerta)\b/.test(q))return "cancelled";
 if(/\b(inconsistenc\w*|divergenc\w*|diferenc\w*|discrepanc\w*)\b/.test(q)&&
   !/\b(cameras? offline|rede|conexao|internet|assinatura|plano)\b/.test(q))return "differences";
 if(/\b(produtos? mais vendidos?|itens? mais vendidos?|qual produto|ranking de produtos|produto mais vendido|produtos? (?:comprados|vendidos) juntos|combina(?:cao|coes) de produtos)\b/.test(q))return "products";
 if(/\b(ticket medio|horario de pico de vendas|horario de maior faturamento|horario de maior movimento de vendas|tempo (?:medio|mediano) (?:de compra|no caixa)|desempenho dos caixas|compras simultaneas|vendas simultaneas|resumo fiscal|resumo de vendas)\b/.test(q))return "operations";
 if(/\b(faturamento|receita de vendas|quanto vendemos|valor (?:total|das vendas)|total (?:em reais|de vendas em reais))\b/.test(q))return "revenue";
 if(/\b(quantas? unidades?|unidades vendidas|quantos? (?:itens?|produtos?) foram vendidos)\b/.test(q))return "units";
 if(/\b(vendas?|cupons?|fiscal|pdv|caixas? registraram|passaram no caixa)\b/.test(q))return "sales";
 if(previous&&/^(?:e\s+)?(?:ontem|hoje|anteontem|esta semana|na semana passada|no mes|nesse periodo|e quanto|e quantas|e quais)(?:\s+.*)?[?.!]*$/.test(q))
   return previous;
 return null;
}
export type PdvAnswer=Readonly<{
 answer:string;caution:string|null;periodLabel:string;suggestions:string[];
 kind:PdvQuestionKind;fromDate:string;toDate:string;complete:boolean;
 sales:readonly PdvMonitoringSale[];
}>;
export function resolvePdvPeriod(input:{message:string;today:string;fromDate:string|null;toDate:string|null}){
 const q=normalize(input.message);
 const explicit=!!(input.fromDate||input.toDate);
 let from=input.fromDate??input.toDate??input.today,to=input.toDate??input.fromDate??input.today;
 if(!explicit){
  if(/\banteontem\b/.test(q))from=to=addDaysToDateOnly(input.today,-2);
  else if(/\bontem\b/.test(q))from=to=addDaysToDateOnly(input.today,-1);
  else if(/\b(?:ultimos|ultimas)\s+(\d{1,2})\s+dias?\b/.test(q)){
   const days=Number(q.match(/\b(?:ultimos|ultimas)\s+(\d{1,2})\s+dias?\b/)![1]);
   if(days<1||days>31)throw new Error("pdv_period_invalid");
   from=addDaysToDateOnly(input.today,1-days);to=input.today;
  }else if(/\b(?:esta|nessa) semana\b/.test(q)){
   const dow=new Date(input.today+"T12:00:00Z").getUTCDay();
   from=addDaysToDateOnly(input.today,-((dow+6)%7));to=input.today;
  }else if(/\b(?:este|nesse) mes\b/.test(q))from=input.today.slice(0,7)+"-01";
 }
 const ms=Date.parse(to+"T00:00:00Z")-Date.parse(from+"T00:00:00Z");
 if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to)||
    !Number.isFinite(ms)||ms<0||ms>=31*86400000)throw new Error("pdv_period_invalid");
 return {fromDate:from,toDate:to};
}
const count=(s:PdvMonitoringSnapshot)=>s.connected&&typeof s.totalSalesCount==="number"?s.totalSalesCount:null;
function label(fromDate:string,toDate:string){
 const show=(d:string)=>d.split("-").reverse().join("/");
 return fromDate===toDate?show(fromDate):show(fromDate)+" a "+show(toDate);
}
const salesTerm=(n:number)=>n===1?"venda registrada":"vendas registradas";
export async function answerPdvIntegrationQuery(input:{
 organizationId:string;kind:PdvQuestionKind;message:string;today:string;
 timeZone:string;fromDate:string|null;toDate:string|null;
 selectedCameraIds?:readonly string[];
 loader?:typeof loadPdvMonitoringSales;
 evidenceLoader?:(sales:readonly PdvMonitoringSale[])=>Promise<Map<string,PdvSaleVisualInfo>>;
 reportScope?:{site?:string;camera?:string};
}):Promise<PdvAnswer>{
 const resolved=resolvePdvPeriod(input);
 // A generic comparison uses the last completed day, never compares a
 // partial current day to a full past day. Explicit dates remain intact.
 const comparisonDefault=input.kind==="comparison"&&!input.fromDate&&!input.toDate&&!/\b(hoje|ontem|anteontem)\b/.test(normalize(input.message));
 const {fromDate,toDate}=comparisonDefault?{fromDate:addDaysToDateOnly(input.today,-1),toDate:addDaysToDateOnly(input.today,-1)}:resolved;
 const fromIso=dateOnlyToIso(fromDate,input.timeZone);
 const toIso=dateOnlyToIso(addDaysToDateOnly(toDate,1),input.timeZone);
 if(!fromIso||!toIso)throw new Error("pdv_period_invalid");
 const periodLabel=label(fromDate,toDate);
 if(input.kind==="comparison"||input.kind==="quality"){
  const base={kind:input.kind,fromDate,toDate,periodLabel,sales:[] as PdvMonitoringSale[],suggestions:["Quais vendas sem análise tivemos ontem?","Qual o ticket médio de ontem?","Compare o faturamento de ontem com a semana passada."]};
  if(fromDate!==toDate)return {...base,complete:false,caution:null,answer:"Para esta análise, selecione um dia de cada vez. Não comparo períodos com cobertura diferente."};
  const data=await import("../daily-reports/data").then(m=>m.loadDailyReport({org:input.organizationId,date:fromDate,...input.reportScope})).catch(()=>null);
  const report=data?.report;
  if(!report?.fiscalIntelligence)return {...base,complete:false,caution:null,answer:"Não consegui confirmar dados fiscais e cobertura completos no escopo e data selecionados. Consulte os Relatórios Diários."};
  if(input.kind==="comparison"){
   const past=report.fiscalComparison,current=report.fiscalIntelligence;
   if(!past)return {...base,complete:false,caution:"Comparação entre dias completos e com o mesmo escopo fiscal.",answer:"Não há uma base anterior conciliada para comparar esse dia. Para hoje, consulte um dia já encerrado; a comparação não mistura dias parciais e completos."};
   const money=(n:number)=>(n/100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
   const delta=(a:number,b:number)=>b>0?((a/b-1)*100).toLocaleString("pt-BR",{maximumFractionDigits:1,signDisplay:"always"})+"%":"sem base percentual";
   return {...base,complete:true,caution:"Comparação entre dias completos, mesmo dia da semana e escopo autorizado. Valores fiscais, não conciliação bancária.",answer:`Em ${periodLabel}, foram ${current.sales} vendas pagas e ${money(current.revenueCents)}. Em ${label(past.date,past.date)}, foram ${past.sales} vendas pagas e ${money(past.revenueCents)}. Variação de faturamento: ${delta(current.revenueCents,past.revenueCents)}. Variação de vendas: ${delta(current.sales,past.sales)}.`};
  }
  const p=report.fiscalSupplementary,scene=report.fiscalSceneContext;
  if(!p)return {...base,complete:false,caution:null,answer:"Não foi possível consolidar a conferência complementar neste dia."};
  return {...base,complete:true,caution:"Parecer baseado nos registros existentes, sem reanálise visual. Não comprova perdas.",answer:`Em ${periodLabel}, ${p.partial} venda(s) tiveram movimentação parcialmente identificada sem contagem; ${p.review} merecem revisão complementar; ${p.insufficient} tiveram análise sem identificação de mercadorias e ${p.unavailable} ficaram sem evidência ou análise completa.`+(p.examples.length?" Exemplos: "+p.examples.slice(0,3).map(s=>new Intl.DateTimeFormat("pt-BR",{timeZone:input.timeZone,hour:"2-digit",minute:"2-digit"}).format(new Date(s.at))+": "+s.title+". "+s.summary).join(" ")+" ":"")+(scene?` Contexto da câmera: ${scene.observations} acontecimentos, ${scene.outsideClipWindows} fora dos intervalos de vídeos disponíveis das vendas desse dia; ${scene.review} marcados para revisão. Isso não indica compras sem pagamento.`:"")+" Consulte as vendas nos Relatórios Diários."};
 }
 const loader=input.loader??loadPdvMonitoringSales;
 const scope={organizationId:input.organizationId,
  ...(input.selectedCameraIds?{selectedCameraIds:input.selectedCameraIds}:{}),
  fromIso,toIso,countDayFromIso:fromIso};
 const readReviewEvidence=input.evidenceLoader??(async (sales:readonly PdvMonitoringSale[])=> {
  const {loadPdvSaleVisualEvidence}=await import("../pdv-legal/sale-visual-evidence");
  return loadPdvSaleVisualEvidence({organizationId:input.organizationId,sales,summaryOnly:true});
 });
 const readReview=async(cursor:PdvMonitoringSnapshot["nextCursor"]):Promise<PresentationPage>=>scanPresentationPage({
  filter:input.kind==="estimate_reviews"?"estimate_review":input.kind==="reviews"?"review":"difference",cursor,limit:40,maxBatches:6,
  read:cursor=>loader({...scope,countDayFromIso:undefined,timelinePage:true,timelinePrefixLimit:40,cursor}),evidence:readReviewEvidence});
 const reviewInitial=input.kind==="differences"||input.kind==="reviews"||input.kind==="estimate_reviews"?await readReview(null):null;
 const initial=reviewInitial??await loader({...scope,
  ...((input.kind==="operations"||input.kind==="products"||input.kind==="revenue"||input.kind==="units")&&fromDate===toDate&&input.selectedCameraIds?.length&&input.selectedCameraIds.length<=32?{completeReportRange:true}:{}),
  ...(input.kind==="cancelled"?{fiscalFilter:"cancelled" as const}:{})});
 const base={kind:input.kind,fromDate,toDate,periodLabel,sales:[] as PdvMonitoringSale[],
  suggestions:["Quantas vendas tivemos hoje?","Tivemos vendas canceladas?","Quantas possíveis inconsistências tivemos hoje?"]};
 if(!initial.connected)return {...base,complete:false,caution:null,
  answer:"Não há uma integração fiscal ativa e autorizada para esta câmera/organização no período consultado. Não vou substituir vendas por acontecimentos das câmeras."};
 if(input.kind==="cancelled"){
  const reversed=await loader({...scope,fiscalFilter:"reversed"});
  const canceledCount=count(initial),reversedCount=count(reversed);
  if(canceledCount===null||!reversed.connected||reversedCount===null)
   return {...base,complete:false,caution:null,answer:"A integração PDV está conectada, mas não consegui confirmar a contagem completa de cancelamentos neste período. Tente novamente."};
  const answer=`No período ${periodLabel}, o PDV Legal registrou ${canceledCount} venda(s) com item cancelado e ${reversedCount} venda(s) revertida(s). Uma venda pode aparecer nas duas categorias; os totais não devem ser somados. Consulte os acontecimentos fiscais abaixo.`;
  // List BOTH cancellation kinds without counting overlapping fiscal receipts twice.
  const merged=new Map<string,PdvMonitoringSale>();
  for(const sale of [...initial.sales,...reversed.sales])merged.set(sale.key,sale);
  const sales=[...merged.values()].sort((a,b)=>Date.parse(b.receivedAt)-Date.parse(a.receivedAt)).slice(0,12);
  return {...base,sales,complete:true,caution:"São registros fiscais, não conclusões da análise visual.",answer};
 }
 if(input.kind==="differences"||input.kind==="reviews"||input.kind==="estimate_reviews"){
  let all=[...initial.sales],cursor=initial.nextCursor,complete=initial.reviewScope==="server_range";
  const seen=new Set(all.map(s=>s.key));
  const visuals=new Map(reviewInitial?.reviewVisuals);
  for(let i=0;i<3&&cursor&&complete;i++){
   const next=await readReview(cursor);
   if(!next.connected||next.reviewScope!=="server_range"){complete=false;break;}
   for(const sale of next.sales)if(!seen.has(sale.key)){seen.add(sale.key);all.push(sale);}
   for(const [key,visual] of next.reviewVisuals)visuals.set(key,visual);
   if(next.nextCursor?.receivedAt===cursor.receivedAt&&next.nextCursor.key===cursor.key){complete=false;break;}
   cursor=next.nextCursor;
  }
  if(cursor)complete=false;
  const n=all.length;
  const detail=all.slice(0,3).map(s=>{
   const at=new Intl.DateTimeFormat("pt-BR",{hour:"2-digit",minute:"2-digit",timeZone:input.timeZone}).format(new Date(s.receivedAt));
   const proposed=saleCustomerPresentation(s,visuals.get(s.key)).found;
   const presentation=saleCustomerPresentation(s,visuals.get(s.key));
   return `${at}, ${s.zoneName??"caixa "+s.terminalId.slice(-4)}: ${presentation.title}, ${s.registeredUnits} unidade(s) fiscal(is)${proposed==null?"":", "+proposed+" item(ns) identificados pela IA"}`;
  });
  const prefix=complete?`Encontrei ${n} venda(s) sinalizada(s)`:`Encontrei pelo menos ${n} venda(s) sinalizada(s) nos registros consultados`;
  return {...base,sales:all.slice(0,12),complete,caution:"São possíveis diferenças para revisão humana, não irregularidades confirmadas. Estimativas visuais podem ser parciais.",
   answer:prefix+` ${input.kind==="estimate_reviews"?"para revisar estimativa":"para revisão"} no período ${periodLabel}. Veja os acontecimentos fiscais abaixo.`+(detail.length?" Exemplos: "+detail.join("; ")+".":"")+
   (!complete?" A busca não cobriu todo o período; não posso afirmar um total exato.":"")};
 }
 const total=count(initial);
 if(total===null)return {...base,complete:false,caution:null,
  answer:"A integração PDV está conectada, mas não consegui confirmar a quantidade completa de vendas desse período. Tente novamente."};
 if(input.kind==="operations"){
  if(initial.sales.length!==total||initial.reportSourceComplete===false)return {...base,complete:false,caution:"Não apresento indicadores exatos com amostra incompleta.",answer:`Encontrei ${total} registros fiscais em ${periodLabel}, mas não consegui carregar todos para consolidar a operação. Consulte um dia ou uma câmera por vez.`};
  const summary=summarizePdvOperations(initial.sales,input.timeZone);
  const overlap=overlappingFiscalSales(initial.sales);
  const money=(c:number|null)=>c===null?"indisponível":(c/100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
  const peak=summary.peak?`${String(summary.peak.hour).padStart(2,"0")}h, com ${money(summary.peak.revenueCents)} em vendas pagas`:"sem vendas pagas";
  const terminal=summary.terminals.map(t=>`caixa ${t.terminal.slice(-4)} (filial ${t.branch}): ${t.sales} vendas pagas, ${money(t.revenueCents)}`).join("; ");
  return {...base,complete:true,caution:"Dados fiscais disponíveis, não conciliação bancária. Duração entre abertura e pagamento não mede espera; simultaneidade não comprova divergência. O dia atual pode estar incompleto.",answer:`No período ${periodLabel}, os registros disponíveis indicam ${summary.sales} vendas pagas sem estorno, ${money(summary.revenueCents)} em valor fiscal, ${summary.units} unidades e ticket médio de ${money(summary.ticketCents)}. Pico por hora local: ${peak}. Tempo mediano entre abertura e pagamento: ${summary.medianSeconds===null?"indisponível":Math.round(summary.medianSeconds)+" segundos"} (amostra: ${summary.durationSamples}). ${overlap.size} registros coincidiram com intervalos de compras de outro caixa da mesma câmera. ${terminal? "Por terminal: "+terminal+".":""}`,suggestions:["Quais possíveis inconsistências tivemos hoje?","Tivemos vendas canceladas?","Qual o ticket médio de ontem?"]};
 }
 if(input.kind==="sales"){
  return {...base,sales:initial.sales.slice(0,12),complete:true,caution:"Contagem de registros fiscais do PDV Legal; não corresponde ao total de acontecimentos detectados pela câmera.",
   answer:`O PDV Legal registrou ${total} ${salesTerm(total)} no período ${periodLabel}. Consulte os acontecimentos fiscais abaixo.`};
 }
 // A normal listing is capped at 60. Never turn a partial sample into an
 // exact monetary total, item ranking or sum of merchandise units.
 const complete=initial.sales.length===total&&initial.reportSourceComplete!==false;
 if(!complete)return {...base,complete:false,caution:"O resumo fiscal dessa consulta é limitado aos registros retornados. Não apresento somas ou rankings parciais como totais.",
  answer:input.kind==="products"
   ?`Há ${total} vendas fiscais no período ${periodLabel}, mas a consulta atual não dispõe de um ranking completo de produtos. Posso informar o total de vendas, cancelamentos ou possíveis diferenças.`
   :`Há ${total} vendas fiscais no período ${periodLabel}, mas ainda não consigo calcular com segurança ${input.kind==="revenue"?"o faturamento total":"as unidades vendidas"} a partir de todos os cupons nessa consulta.`};
 if(input.kind==="products"){
  // Only consult exact receipts already returned by the authorized loader.
  // The product helper fails closed if any item's quantity does not reconcile.
  const products=await import("../pdv-legal/product-intelligence").then(m=>m.loadPdvProductIntelligence(input.organizationId,initial.sales)).catch(()=>null);
  if(!products)return {...base,complete:false,caution:"Não apresento ranking parcial como completo.",answer:"Não consegui conciliar todos os itens fiscais das vendas autorizadas neste período. Tente consultar um dia ou uma câmera por vez."};
  return {...base,complete:true,caution:"Produtos registrados nas vendas pagas e não estornadas; exclui itens cancelados. Combinações não representam estoque atual.",answer:`No período ${periodLabel}, entre ${products.receipts} vendas pagas nos registros consultados, os produtos com mais unidades foram: ${products.products.map(p=>p.name+": "+p.units+" unidade(s), "+p.receipts+" compra(s)").join("; ")||"nenhum"}. Combinações repetidas: ${products.pairs.map(p=>p.names.join(" + ")+": "+p.receipts+" compras").join("; ")||"nenhuma"}.`};
 }
 if(input.kind==="units"){
  const units=initial.sales.reduce((sum,s)=>sum+s.registeredUnits,0);
  return {...base,complete:true,caution:"Soma das unidades fiscais registradas; não é contagem comprovada por vídeo.",
   answer:`No período ${periodLabel}, ${total} vendas registraram ${units} unidade(s) no PDV Legal.`};
 }
 const sum=initial.sales.filter(s=>!s.isReversed).reduce((acc,s)=>acc+(s.totalAmount??0),0);
 const allValued=initial.sales.every(s=>s.totalAmount!==null);
 return {...base,complete:allValued,caution:"Soma de valores fiscais informados, excluindo vendas revertidas; não é conciliação financeira nem confirmação de recebimento.",
  answer:allValued?`No período ${periodLabel}, a soma dos valores fiscais das ${total} vendas, sem as revertidas, foi ${sum.toLocaleString("pt-BR",{style:"currency",currency:"BRL"})}.`:
   "Os valores fiscais de algumas vendas estão ausentes; não posso informar um faturamento exato."};
}

/** Temporal candidates are not verified visit/receipt associations. The
 * canonical report's reported transaction time is not a payment instant. */
export type DailyFact=Readonly<{id:string;at:string;status:string;channel:string|null}>;
export type DailyWindow=Readonly<{id:string;started_at:string;ended_at:string;status:string;session_type?:string;chapter_count:number;probable_people_count?:number|null;thumbnail_asset_id?:string|null}>;
export type DailyCandidate=Readonly<{kind:"sale"|"cancelled"|"pending"|"ambiguous"|"unmatched";count:number;factId?:string;cancelledTransactionTimes?:readonly string[]}>;
/** Competing observations can reserve a timestamp without creating a second
 * visible period. A report for one civil day cannot resolve a crossing visit. */
export type DailyCandidateScope=Readonly<{from:string;to:string;competitors:readonly DailyWindow[];cancellationFromMs?:number|null}>;
// Source transaction times only. Never use them as the instant of cancellation,
// proof of return or the identity of a buyer. Preserve distinct simultaneous attempts.
function canShowCancellations(facts:readonly DailyFact[],complete:boolean,scope?:DailyCandidateScope){
 if(!scope||!complete)return false;
 const from=Date.parse(scope.from),to=Date.parse(scope.to);
 return from<to&&new Set(facts.map(f=>f.id)).size===facts.length&&facts.every(f=>{
  const at=Date.parse(f.at);
  return !!f.id&&from<=at&&at<to&&["Sucesso","Cancelada","Pendente"].includes(f.status);
 });
}
function cancellationTimes(facts:readonly DailyFact[],scope:DailyCandidateScope){
 const floor=scope.cancellationFromMs===undefined?Date.parse(scope.from):scope.cancellationFromMs;
 if(floor===null||!Number.isFinite(floor))return [];
 return facts.filter(f=>f.channel==="tef"&&f.status==="Cancelada"&&Date.parse(f.at)>=floor)
 .map(f=>f.at).sort((a,b)=>Date.parse(a)-Date.parse(b));
}

// Compute once using all visible closed periods, before filtering or pagination.
// A competitor that began yesterday is not a visible period in today's list.
export function unplacedCancellations(windows:readonly DailyWindow[],facts:readonly DailyFact[],complete:boolean,scope:DailyCandidateScope){
 if(!canShowCancellations(facts,complete,scope))return [];
 const from=Date.parse(scope.from),to=Date.parse(scope.to);
 const intervals=windows.map(w=>[Date.parse(w.started_at),Date.parse(w.ended_at)])
  .filter(([a,b])=>from<=a&&a<b&&b<to);
 return cancellationTimes(facts,scope).filter(t=>{
  const at=Date.parse(t);
  return !intervals.some(([a,b])=>a<=at&&at<=b);
 });
}
export function dailyCandidates(windows:readonly DailyWindow[],facts:readonly DailyFact[],complete:boolean,scope?:DailyCandidateScope){
 const matches=new Map<string,DailyCandidate>();
 const showCancellations=canShowCancellations(facts,complete,scope);
 const unique=new Map([...windows,...(scope?.competitors??[])].map(w=>[w.id,w]));
 const intervals=[...unique.values()].map(w=>({id:w.id,from:Date.parse(w.started_at),to:Date.parse(w.ended_at)}));
 const from=scope?Date.parse(scope.from):-Infinity,to=scope?Date.parse(scope.to):Infinity;
 const scopeValid=from<to;
 const contains=(at:number)=>scopeValid&&at>=from&&at<to;
 const counts=new Map<string,number>(),byWindow=new Map<string,DailyFact[]>();
 // An application transaction timestamp is not a pickup timestamp.
 const eligible=facts.filter(f=>f.channel==="tef"&&Number.isFinite(Date.parse(f.at))&&contains(Date.parse(f.at)));
 for(const f of eligible){
  const at=Date.parse(f.at);
  const candidates=intervals.filter(w=>w.from<=at&&at<=w.to&&w.from<w.to);
  counts.set(f.id,candidates.length);
  for(const w of candidates){const list=byWindow.get(w.id)??[];list.push(f);byWindow.set(w.id,list);}
 }
 for(const w of windows){
  const list=byWindow.get(w.id)??[];
  const start=Date.parse(w.started_at),end=Date.parse(w.ended_at);
  const valid=Number.isFinite(start)&&Number.isFinite(end)&&start<end&&contains(start)&&end<to;
  const f=list[0];
  const kind:DailyCandidate["kind"]=!complete||!valid||list.length>1||(f&&counts.get(f.id)!==1)?"ambiguous":
    !f?"unmatched":f.status==="Sucesso"?"sale":f.status==="Cancelada"?"cancelled":f.status==="Pendente"?"pending":"ambiguous";
  const times=scope&&showCancellations&&valid?cancellationTimes(list,scope):[];
  matches.set(w.id,{kind,count:list.length,...(times.length?{cancelledTransactionTimes:times}:{}),...(f&&kind!=="ambiguous"&&kind!=="unmatched"?{factId:f.id}:{})});
 }
 return matches;
}
export const candidateTitles:Record<DailyCandidate["kind"],string>={
 sale:"Venda registrada no intervalo",cancelled:"Cancelamento registrado no intervalo",
 pending:"Transação pendente no intervalo",ambiguous:"Vínculo fiscal em revisão",
 unmatched:"Período sem correspondência fiscal no horário",
};
export function dailyFactCounts(facts:readonly DailyFact[]){
 return {sales:facts.filter(f=>f.status==="Sucesso").length,cancelled:facts.filter(f=>f.status==="Cancelada").length,
 pending:facts.filter(f=>f.status==="Pendente").length,app:facts.filter(f=>f.channel==="ecommerce"&&f.status==="Sucesso").length};
}

export type DailySaleReference=Readonly<{state:"processing"|"compatible"|"difference"|"unverified"|"review_estimate";
 title:string;summary:string;sold:number|null;found:number|null;cancelledUnits:number;itemCancellation:boolean;fiscalDetails?:import("../pdv/local-fiscal-details").LocalFiscalDetails;totalAmount?:number|null}>;
export type DailyPeriodCategory="compatible"|"difference"|"cancelled"|"pending"|"review"|"unmatched"|"ambiguous"|"visual";
export const periodCategoryTitles:Record<DailyPeriodCategory,string>={
 compatible:"Estimativa compatível na venda",difference:"Possível divergência na venda",
 cancelled:"Cancelamento registrado",pending:"Transação pendente",review:"Venda em conferência",
 unmatched:"Sem venda no caixa nesse horário",ambiguous:"Venda em revisão",
 visual:"Movimentação para revisar",
};
export function periodCategory(candidate:DailyCandidate|undefined,sale:DailySaleReference|undefined,visual:boolean):DailyPeriodCategory{
 if(visual)return "visual";
 if(candidate?.kind==="cancelled"||candidate?.kind==="sale"&&sale?.itemCancellation)return "cancelled";
 if(candidate?.kind==="pending")return "pending";
 if(candidate?.kind==="sale")return sale?.state==="compatible"?"compatible":sale?.state==="difference"?"difference":"review";
 if(candidate?.kind==="unmatched")return "unmatched";
 return "ambiguous";
}
export function peopleByHour(windows:readonly DailyWindow[],hourOf:(iso:string)=>number){
 const hours=Array.from({length:24},()=>({people:0,unknown:0}));
 for(const w of windows){
  const hour=hourOf(w.started_at),h=hours[hour];if(!h)continue;
  const n=w.probable_people_count;
  if(typeof n==="number"&&Number.isSafeInteger(n)&&n>0)h.people+=n;
  else h.unknown++;
 }
 return hours;
}

export const reviewOptions=[["all","Todas"],["difference","Possível divergência na venda"],["visual","Movimentação para revisar"],["compatible","Estimativa compatível na venda"],["cancelled","Cancelamentos"],["pending","Transações pendentes"],["review","Vendas em conferência"],["needs_review","Todas que precisam de conferência"],["unmatched","Sem venda no caixa nesse horário"],["ambiguous","Correspondência em revisão"]] as const;
export const fiscalOptions=[["all","Todas"],["sale","Venda registrada"],["cancelled","Transação cancelada"],["pending","Transação pendente"],["unmatched","Sem venda no caixa"],["ambiguous","Em revisão"]] as const;
export type PeriodSelection={day:string;review:string;fiscal:string;hour:string;page:number};
export type PeriodListData={rows:DailyWindow[];candidates:Map<string,DailyCandidate>;saleReferences:Map<string,DailySaleReference>;visualReviews:Map<string,string>};
export const hourOf=(v:string)=>Number(new Intl.DateTimeFormat("en-US",{timeZone:"America/Sao_Paulo",hour:"2-digit",hourCycle:"h23"}).format(new Date(v)));
export function periodSelection(day:string,raw:Record<string,string|string[]|undefined>):PeriodSelection{
 const scalar=(key:string)=>typeof raw[key]==="string"?raw[key] as string:"";
 return {day,review:reviewOptions.some(x=>x[0]===scalar("review"))?scalar("review"):"all",fiscal:fiscalOptions.some(x=>x[0]===scalar("fiscal"))?scalar("fiscal"):"all",
 hour:/^(?:[01]?\d|2[0-3])$/.test(scalar("hour"))?String(Number(scalar("hour"))):"",page:Math.max(1,Number.parseInt(scalar("page"),10)||1)};
}
export const PERIOD_PAGE_SIZE=20;
export function periodHref(s:PeriodSelection,id?:string){
 return "/dashboard/sessions"+(id?"/"+encodeURIComponent(id):"")+"?"+new URLSearchParams({day:s.day,review:s.review,fiscal:s.fiscal,...(s.hour?{hour:s.hour}:{}),page:String(s.page)});
}
const hasCancelledTransaction=(c?:DailyCandidate)=>c?.kind==="cancelled"||!!c?.cancelledTransactionTimes?.length;
export function periodRows(data:PeriodListData,s:PeriodSelection){
 return data.rows.map(w=>{
 const candidate=data.candidates.get(w.id),sale=candidate?.factId?data.saleReferences.get(candidate.factId):undefined,visual=data.visualReviews.get(w.id);
 return {w,candidate,sale,visual,category:periodCategory(candidate,sale,!!visual)};
 }).filter(({w,category,candidate,sale})=>(s.review==="all"||s.review==="needs_review"||s.review===category||
  (s.review==="cancelled"&&(hasCancelledTransaction(candidate)||sale?.itemCancellation)))&&
  (s.fiscal==="all"||s.fiscal===(candidate?.kind??"ambiguous")||(s.fiscal==="cancelled"&&hasCancelledTransaction(candidate)))&&(!s.hour||hourOf(w.started_at)===Number(s.hour)))
 .sort((a,b)=>Date.parse(b.w.started_at)-Date.parse(a.w.started_at)||a.w.id.localeCompare(b.w.id));
}
export function periodNavigation(data:PeriodListData,s:PeriodSelection,id:string){
 const rows=periodRows(data,s);const index=rows.findIndex(x=>x.w.id===id);
 if(index<0)return null;
 return {page:Math.floor(index/PERIOD_PAGE_SIZE)+1,previous:rows[index-1]??null,next:rows[index+1]??null};
}
export function periodDescription(candidate:DailyCandidate|undefined,sale:DailySaleReference|undefined,visual:string|undefined){
 const n=candidate?.cancelledTransactionTimes?.length??0;
 if(n&&(candidate?.kind==="ambiguous"||visual)){
  const label=n===1?"Uma transação cancelada no caixa":n+" transações canceladas no caixa";
  return label+" neste intervalo. "+(visual||"Confira nas imagens a qual atendimento cada registro se refere.");
 }
 if(visual)return visual;
 if(sale)return "Venda no horário: "+sale.title+". "+sale.summary;
 switch(candidate?.kind){
 case "cancelled":return "Uma transação foi cancelada neste horário. Confira o que a pessoa levou.";
 case "pending":return "Uma transação ficou pendente neste horário.";
 case "sale":return "Há uma venda registrada neste horário. Confira as imagens.";
 case "unmatched":return "Nenhuma venda de caixa localizada no horário.";
 default:return "Confira as imagens e as vendas relacionadas.";
 }
}
export const periodTitle=(c:DailyPeriodCategory)=>periodCategoryTitles[c];

/** A reported unpaid/cancelled transaction is not a receipt for a visit. */
export function reportedPeriodItems(raw:unknown){
 if(!Array.isArray(raw)||!raw.length||raw.length>100)return null;
 const items:{name:string;quantity:number}[]=[];
 for(const x of raw){
  if(!x||typeof x.name!=="string"||!x.name.trim()||x.name.length>200||typeof x.quantityMilli!=="string"||
  !/^\d{1,12}$/.test(x.quantityMilli)||!Number.isSafeInteger(x.occurrences)||x.occurrences<1||x.occurrences>10000)return null;
  const quantity=Number(x.quantityMilli)*x.occurrences/1000;
  if(!Number.isFinite(quantity)||quantity<=0||quantity>1e9)return null;
  items.push({name:x.name,quantity});
 }
 return items;
}

// Number the chronological periods of this day, independent of current filters
// and pagination. These are display ordinals, not identities or buyer counts.
export function dailyPeriodOrdinals(rows:readonly DailyWindow[]){
 return new Map([...rows].sort((a,b)=>Date.parse(a.started_at)-Date.parse(b.started_at)||a.id.localeCompare(b.id)).map((r,i)=>[r.id,i+1]));
}
export function periodSummaryMetrics(sale:DailySaleReference|undefined){
 if(!sale)return [];
 const items:string[]=[];
 if(sale.sold!==null)items.push("Vendidos no horário: "+sale.sold);
 if(sale.found!==null)items.push("Encontrados no caixa: "+sale.found);
 if(sale.itemCancellation)items.push("Cancelados: "+sale.cancelledUnits);
 if(typeof sale.totalAmount==="number"&&Number.isFinite(sale.totalAmount))items.push(new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(sale.totalAmount));
 const methods={cash:"Dinheiro",pix:"Pix",debit:"Débito",credit:"Crédito",other:"Outro",unknown:"Não informado"} as const;
 const payment=[...new Set(sale.fiscalDetails?.payments?.map(p=>methods[p.method])??[])];
 if(payment.length)items.push(payment.join(" + "));
 return items;
}

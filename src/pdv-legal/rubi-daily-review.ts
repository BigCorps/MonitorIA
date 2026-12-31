/** Temporal candidates are not verified visit/receipt associations. The
 * canonical report's reported transaction time is not a payment instant. */
export type DailyFact=Readonly<{id:string;at:string;status:string;channel:string|null}>;
export type DailyWindow=Readonly<{id:string;started_at:string;ended_at:string;status:string;chapter_count:number;probable_people_count?:number|null;thumbnail_asset_id?:string|null}>;
export type DailyCandidate=Readonly<{kind:"sale"|"cancelled"|"pending"|"ambiguous"|"unmatched";count:number;factId?:string}>;
export function dailyCandidates(windows:readonly DailyWindow[],facts:readonly DailyFact[],complete:boolean){
 const matches=new Map<string,DailyCandidate>();
 const intervals=windows.map(w=>({id:w.id,from:Date.parse(w.started_at),to:Date.parse(w.ended_at)}));
 const counts=new Map<string,number>(),byWindow=new Map<string,DailyFact[]>();
 // An application transaction timestamp is not a pickup timestamp.
 const eligible=facts.filter(f=>f.channel==="tef"&&Number.isFinite(Date.parse(f.at)));
 for(const f of eligible){
  const at=Date.parse(f.at);
  const candidates=intervals.filter(w=>w.from<=at&&at<=w.to&&w.from<w.to);
  counts.set(f.id,candidates.length);
  for(const w of candidates){const list=byWindow.get(w.id)??[];list.push(f);byWindow.set(w.id,list);}
 }
 for(const w of windows){
  const list=byWindow.get(w.id)??[];
  const valid=Number.isFinite(Date.parse(w.started_at))&&Date.parse(w.started_at)<Date.parse(w.ended_at);
  const f=list[0];
  const kind:DailyCandidate["kind"]=!complete||!valid||list.length>1||(f&&counts.get(f.id)!==1)?"ambiguous":
    !f?"unmatched":f.status==="Sucesso"?"sale":f.status==="Cancelada"?"cancelled":f.status==="Pendente"?"pending":"ambiguous";
  matches.set(w.id,{kind,count:list.length,...(f&&kind!=="ambiguous"&&kind!=="unmatched"?{factId:f.id}:{})});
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
 title:string;summary:string;sold:number|null;found:number|null;cancelledUnits:number;itemCancellation:boolean}>;
export type DailyPeriodCategory="compatible"|"difference"|"cancelled"|"pending"|"review"|"unmatched"|"ambiguous"|"visual";
export const periodCategoryTitles:Record<DailyPeriodCategory,string>={
 compatible:"Estimativa compatível na venda",difference:"Possível divergência na venda",
 cancelled:"Cancelamento registrado",pending:"Transação pendente",review:"Venda em conferência",
 unmatched:"Visita em revisão · vínculo não identificado",ambiguous:"Vínculo fiscal em revisão",
 visual:"Situação adversa · revisão visual",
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

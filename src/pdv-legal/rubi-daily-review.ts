/** Temporal candidates are not verified visit/receipt associations. The
 * canonical report's reported transaction time is not a payment instant. */
export type DailyFact=Readonly<{id:string;at:string;status:string;channel:string|null}>;
export type DailyWindow=Readonly<{id:string;started_at:string;ended_at:string;status:string;chapter_count:number}>;
export type DailyCandidate=Readonly<{kind:"sale"|"cancelled"|"pending"|"ambiguous"|"unmatched";count:number}>;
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
  matches.set(w.id,{kind,count:list.length});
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

import {compareReviewedExit} from "../lib/visit-measured-units";
import {receiptChannels,type LinkedReview} from "./rubi-human-review";
import {currentPart,type PartCursor} from "./rubi-period-map";
import {periodPart,type PeriodReviewAnchor} from "./rubi-period-review";
import type {DetailObservation,ReviewSequence} from "./rubi-product-continuity";
import type {periodReportContext,periodStationWindows} from "./rubi-period-evidence";

type Chapter={eventId:string;startedAt:string;endedAt:string;eventType:string};
type Cue="entry"|"remove"|"return"|"merchandise"|"hands"|"door"|"exit"|"sale"|"cancelled"|"pending";
type Point={kind:Cue;at:number;text:string;eventId?:string;part?:number};
type Inputs={
 session:{id:string;startedAt:string;endedAt:string;chapters:readonly Chapter[]};
 observations:readonly (DetailObservation&{sequence?:ReviewSequence})[];
 windows:ReturnType<typeof periodStationWindows>;
 context:ReturnType<typeof periodReportContext>;
 itemCancelled:boolean;
 human:LinkedReview|null;
 anchor:PeriodReviewAnchor|null;
 segment?:PartCursor;
};

// Only project decisions already validated for this exact period. Neither
// contextual sales nor machine estimates participate in the comparison.
function reviewedPayment(review:LinkedReview|null){
 if(!review)return "Conferência manual indisponível neste trecho.";
 if(review.changed)return "As imagens ou o relatório mudaram. Confira o período novamente.";
 if(review.decision==="reopened")return "Conferência reaberta.";
 if(review.decision==="unclear")return "Imagens inconclusivas na conferência manual.";
 if(!review.decision)return "Aguardando conferência manual.";
 const summary=[review.decision==="recheck"?"Rever possível diferença":"Imagens conferidas"];
 if(review.taken!==null)summary.push("retiradas "+review.taken);
 if(review.returned!==null)summary.push("devoluções "+review.returned);
 if(review.units!==null)summary.push("na saída "+review.units);
 const selected=review.choices.filter(r=>review.links.includes(r.key));
 if(!selected.length||selected.length!==review.links.length||selected.some(r=>r.claimed)||review.units===null){
  summary.push("sem vínculo confirmado");
 }else{
  const channels=[...new Set(selected.map(r=>receiptChannels[r.channel]))];
  summary.push("vínculo manual ("+channels.join(", ")+")");
  const result=compareReviewedExit(review.units,selected,review.comparable);
  summary.push(!result?"medidas sem comparação":result.difference===0?
   "quantidades iguais, produtos a conferir":"quantidades diferentes, "+result.paid+" nos comprovantes");
 }
 return summary.join(" · ")+".";
}

/** Read-only navigation within the already authorized detail. No new
 * observations, playback grants, inventory totals or attribution by clock. */
export function periodJourney({session,observations,windows,context,itemCancelled,human,segment,anchor}:Inputs){
 const start=Date.parse(session.startedAt),end=Date.parse(session.endedAt);
 const byKind=new Map<Cue,Point>();
 const chapters=new Map(session.chapters.map(ch=>[ch.eventId,ch]));
 if(chapters.size!==session.chapters.length)chapters.clear();
 function add(kind:Cue,at:number,text:string,eventId?:string){
  if(!Number.isSafeInteger(at)||at<start||at>end)return;
  if(eventId!==undefined){
   const ch=chapters.get(eventId);
   if(!ch||!eventId||!(Date.parse(ch.startedAt)<=at&&at<=Date.parse(ch.endedAt)))return;
  }
  const prev=byKind.get(kind);
  if(prev&&((kind==="door"||kind==="exit")?prev.at>=at:prev.at<=at))return;
  byKind.set(kind,{kind,at,text,eventId});
 }
 for(const ch of chapters.values()){
  if(ch.eventType==="person_entered")add("entry",Date.parse(ch.startedAt),"Possível entrada",ch.eventId);
  if(ch.eventType==="person_exited")add("exit",Date.parse(ch.startedAt),"Possível saída",ch.eventId);
 }
 const labels={door:"Movimento perto da porta",remove:"Possível retirada",
  return:"Possível devolução",merchandise:"Movimento de produto inconclusivo"};
 for(const w of windows)add(w.kind,w.fromMs,labels[w.kind],w.eventId);
 for(const o of observations){
  const p=o.product,reason=o.sequence?.reason;
  const blocked=reason==="repeat"||reason==="overlap";
  if(p){
   const units=(n:number|null)=>n===null?"inconclusivo":"≈ "+n;
   const text=blocked?"Mãos e bancada inconclusivas por repetição ou sobreposição":
    "Mãos "+units(p.hands)+" · bancada "+units(p.counter);
   add("hands",p.atMs,text,o.eventId);
  }
  if(o.trail){
   const text=!blocked&&reason==="approach"?"Movimento até a soleira":"Movimento perto da porta";
   add("door",o.trail.doorFromMs,text,o.eventId);
  }
 }
 for(const row of context??[]){
  const kind=row.status==="Transação cancelada"?"cancelled":row.status==="Transação pendente"?"pending":"sale";
  add(kind,row.atMs,row.status+" · "+row.channel);
 }
 const rows=[...byKind.values()].sort((a,b)=>a.at-b.at);
 // A point exactly at the cut belongs to the later part. Never send a
 // transaction or the exclusive endpoint to a guessed video.
 if(segment&&anchor&&anchor.id===session.id&&anchor.fromMs===start&&anchor.toMs===end&&currentPart(anchor,segment)){
  for(const point of rows){
   if(!point.eventId||point.at>=end)continue;
   let lo=0,hi=segment.count-1;
   while(lo<=hi){
    const mid=Math.floor((lo+hi)/2),part=periodPart(anchor,mid);
    if(!part)break;
    if(point.at<part.fromMs)hi=mid-1;
    else if(point.at>=part.toMs)lo=mid+1;
    else{point.part=mid+1;break;}
   }
  }
 }
 const notes:string[]=[];
 if(!byKind.has("entry"))notes.push("Entrada sem confirmação.");
 if(!byKind.has("hands"))notes.push("Sem leitura das mãos e da bancada.");
 if(!byKind.has("exit"))notes.push("Saída sem confirmação.");
 if(!context)notes.push("Transações do intervalo indisponíveis.");
 else if(!context.length)notes.push("Sem transação nesse intervalo.");
 else notes.push("O horário da transação não identifica quem pagou.");
 if(byKind.has("cancelled"))notes.push("O cancelamento pode ter ocorrido em outro horário.");
 if(itemCancelled)notes.push("Há itens cancelados na venda do horário.");
 return {rows,notes:notes.join(" "),payment:reviewedPayment(human)};
}

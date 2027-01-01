import React from "react";
import Link from "next/link";
import type {periodJourney} from "@/src/pdv-legal/rubi-period-journey";

export function PeriodJourney({journey,timezone,segmentHref,manual}:{
 journey:ReturnType<typeof periodJourney>;timezone:string;segmentHref:(part:number)=>string;manual:boolean
}){
 const clock=new Intl.DateTimeFormat("pt-BR",{timeZone:timezone,hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
 const day=new Intl.DateTimeFormat("pt-BR",{timeZone:timezone,day:"2-digit",month:"2-digit"});
 const rows=journey.rows,overnight=rows.length>1&&day.format(rows[0].at)!==day.format(rows[rows.length-1].at);
 return <section aria-label="Resumo da visita" style={{minWidth:0,overflowWrap:"anywhere"}}>
  {rows.length?<><h3>Momentos para conferir</h3>
   <ol style={{listStyle:"none",padding:0,display:"grid",gap:10}}>
    {rows.map(r=><li key={r.kind} style={{display:"flex",alignItems:"baseline",flexWrap:"wrap",gap:"4px 10px"}}>
     <time dateTime={new Date(r.at).toISOString()} style={{fontVariantNumeric:"tabular-nums"}}>
      {overnight?day.format(r.at)+" ":""}{clock.format(r.at)}
     </time>
     <strong>{r.text}</strong>
     {r.eventId?<><Link prefetch={false} href={r.part?segmentHref(r.part):"#videos"}>
      {r.part?"Trecho "+r.part:"Imagens"}</Link>
      <Link prefetch={false} href={"/dashboard/events/"+encodeURIComponent(r.eventId)}>Ver registro</Link></>:
      <a href="#transacoes">Ver transações</a>}
    </li>)}
   </ol>
   <small>Primeiro registro por tipo e último na porta e na saída. Os horários são referências e podem envolver pessoas diferentes.</small></>:null}
  <p>{journey.notes}</p>
  <p><strong>Conferência manual</strong> · {journey.payment} {manual?<a href="#conferencia">Ver conferência</a>:null}</p>
 </section>;
}

"use client";
import Link from "next/link";
import React,{useState,useTransition} from "react";
import type {PartCursor,PartIndex} from "@/src/pdv-legal/rubi-period-map";
import type {loadPartIndex} from "@/src/pdv-legal/rubi-period-map-service";

export function PeriodParts({sessionId,cursor,href,timezone,loadIndexAction}:{
 sessionId:string;cursor:PartCursor;href:string;timezone:string;loadIndexAction:typeof loadPartIndex
}){
 const [index,setIndex]=useState<PartIndex|null|undefined>(undefined);
 const [busy,start]=useTransition();
 function load(page?:number){
  start(async()=>{
   try{setIndex(await loadIndexAction(sessionId,cursor,page));}
   catch{setIndex(null);}
  });
 }
 return <section aria-label="Índice de trechos">
  <button type="button" className="panel-secondary-action" disabled={busy}
   onClick={()=>load(index?.page)}>
   {busy?"Consultando trechos…":index?"Atualizar índice":"Consultar trechos por horário"}
  </button>
  <div aria-live="polite">
   {index===null?<p>Não foi possível consultar os trechos. Atualize o período e tente novamente.</p>:null}
   {index&&!busy?<PartLinks index={index} current={cursor.number} href={href} timezone={timezone}/>:null}
  </div>
  {index&&index.pages>1?<div>
   <button type="button" disabled={busy||index.page===1} onClick={()=>load(index.page-1)}>Anteriores</button>
   {" "}Página {index.page} de {index.pages}{" "}
   <button type="button" disabled={busy||index.page===index.pages} onClick={()=>load(index.page+1)}>Seguintes</button>
  </div>:null}
 </section>;
}

export function PartLinks({index,current,href,timezone}:{
 index:PartIndex;current:number;href:string;timezone:string
}){
 const clock=new Intl.DateTimeFormat("pt-BR",{timeZone:timezone,day:"2-digit",month:"2-digit",
  hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
 const labels={registered:"Par registrado",missing:"Sem par registrado",unknown:"Consulta indisponível"};
 return <>
  <p>Os pares reúnem Geral e Caixa. Abra o trecho para conferir a reprodução. Sem par, consulte as imagens e os vídeos avulsos.</p>
  <ol style={{listStyle:"none",padding:0}}>
   {index.rows.map(row=><li key={row.number} style={{marginBlock:8}}>
    <Link prefetch={false} aria-current={row.number===current?"page":undefined}
     href={href+"&parte="+row.number+"#videos"}>
     <strong>Trecho {row.number}{row.number===current?" (atual)":""}</strong>
     {" · "}{labels[row.state]}<br/>{clock.format(row.startMs)} – {clock.format(row.endMs)}
    </Link>
   </li>)}
  </ol>
 </>;
}

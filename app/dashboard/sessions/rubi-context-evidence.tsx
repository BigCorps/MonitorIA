"use client";

import Link from "next/link";
import {useState} from "react";
import type {Evidence,Slice} from "@/src/pdv-legal/rubi-continuity";
import {PdvSaleMedia} from "../events/pdv-sale/sale-media";

const clock=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const label=(e:Evidence)=>e.camera+" · "+clock.format(e.from)+(e.to===e.from?"":" – "+clock.format(e.to));

// Keep the original event links and player. Only mount videos selected by
// the operator, one per camera, without implying a synchronized recording.
export function RubiContextEvidence({rows,focus}:{rows:readonly Evidence[]|null;focus:Slice}){
 const [selection,setSelection]=useState<Partial<Record<Evidence["camera"],string>>>({});
 if(!rows)return <p>Não foi possível consultar os registros complementares.</p>;
 if(!rows.length)return <p>Sem imagens complementares disponíveis nessa janela.</p>;
 const videos=rows.flatMap(e=>e.clipId&&selection[e.camera]===e.clipId?
   [{id:e.clipId,label:label(e),url:"/api/storage-assets/"+e.clipId}]:[]);
 return <details onToggle={ev=>{if(!ev.currentTarget.open)setSelection({});}}>
  <summary style={{cursor:"pointer"}}>Conferir imagens próximas ({rows.length})</summary>
  <p>Até um minuto antes e depois. Escolha um vídeo por câmera e compare os relógios. Os trechos podem mostrar visitas diferentes.</p>
  <ol style={{padding:0,listStyle:"none"}}>
   {rows.map(e=>{
    const active=!!e.clipId&&selection[e.camera]===e.clipId;
    return <li key={e.eventId} style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:10,paddingBlock:8}}>
     <span><strong>{label(e)}</strong><br/><small>{e.to<focus.a?"Antes":e.from>focus.b?"Depois":focus.a===focus.b?(e.clipId?"Abrange o horário do relatório":"Fotos próximas ao horário"):"Durante o trecho"}</small></span>
     {e.clipId?<button type="button" className="panel-secondary-action" aria-pressed={active}
       aria-label={(active?"Fechar vídeo ":"Ver vídeo ")+label(e)}
       onClick={()=>setSelection(prev=>({...prev,[e.camera]:active?undefined:e.clipId}))}>{active?"Fechar vídeo":"Ver vídeo"}</button>:null}
     <Link prefetch={false} href={"/dashboard/events/"+e.eventId}>{e.imageId?"Ver fotos":"Ver acontecimento"}</Link>
    </li>;
   })}
  </ol>
  {videos.length?<PdvSaleMedia period images={[]} posterUrl={null} videos={videos}/>:null}
  <p>Compare as embalagens nas mãos e na bancada, inclusive as sobrepostas. Acompanhe o que segue até a porta. Se a imagem se perder, deixe a quantidade em aberto.</p>
 </details>;
}

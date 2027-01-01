"use client";

import React,{lazy,Suspense,useState,useTransition} from "react";

const PdvSaleMedia=lazy(async()=>({default:(await import("../events/pdv-sale/sale-media")).PdvSaleMedia}));
type RescueRow=Readonly<{eventId:string;index:number;fromMs:number;toMs:number;partial:boolean;total:number}>;
const date=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",day:"2-digit",month:"2-digit",year:"numeric"});
const time=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const dayStart=Date.parse("2026-12-31T00:00:00-03:00");
const dayEnd=Date.parse("2027-01-01T00:00:00-03:00");
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// Only a local, authenticated event route is selectable. The requested
// interval is shared by both fragments when the recording has a gap.
export function rescueClip({eventId,index,fromMs,toMs,partial,total}:RescueRow){
 if(!uuid.test(eventId)||!Number.isSafeInteger(index)||index<1||index>total||
    !(total===1||total===2&&partial)||!Number.isSafeInteger(fromMs)||!Number.isSafeInteger(toMs)||
    fromMs<dayStart||fromMs>=dayEnd||fromMs>=toMs||toMs>8640000000000000)return null;
 const a=date.format(fromMs),b=date.format(toMs);
 const interval=a+" · "+time.format(fromMs)+" – "+(a===b?"":b+" · ")+time.format(toMs)+" BRT";
 const status=partial?"Recuperação parcial"+(total>1?" · trecho "+index+" de "+total:""):"Vídeo recuperado";
 return {id:eventId+"-"+index,url:`/api/pdv/rubi-rescue/${eventId}/${index}`,
   label:"Caixa · "+status,interval};
}

export function RubiRescue({rows}:{rows:readonly RescueRow[]}){
 const [selected,setSelected]=useState<string|null>(null);
 const clips=rows.flatMap(row=>{const clip=rescueClip(row);return clip?[clip]:[];});
 if(!clips.length)return <p>Nenhum vídeo recuperado disponível neste intervalo.</p>;
 return <div>
  <p role="status">{clips.length===1?"1 vídeo recuperado do Caixa":clips.length+" vídeos recuperados do Caixa"}</p>
  <p>Os horários indicam o intervalo solicitado. Os cortes são aproximados e podem deixar trechos de fora.</p>
  <ul style={{listStyle:"none",padding:0}}>
   {clips.map(clip=>{
    const open=selected===clip.id,action=open?"Fechar vídeo":"Ver vídeo";
    return <li key={clip.id} style={{paddingBlock:8,minWidth:0}}>
     <div style={{display:"flex",alignItems:"center",flexWrap:"wrap",gap:10}}>
      <span><strong>{clip.label}</strong><br/>{clip.interval}</span>
      <button type="button" className="panel-secondary-action" style={{minHeight:44}}
       aria-expanded={open} aria-label={action+" · "+clip.label+" · "+clip.interval}
       onClick={()=>setSelected(open?null:clip.id)}>{action}</button>
     </div>
     {open?<Suspense fallback={<p role="status">Carregando o vídeo…</p>}>
      <PdvSaleMedia period images={[]} posterUrl={null} videos={[clip]}/>
     </Suspense>:null}
    </li>;
   })}
  </ul>
 </div>;
}

type Focus=Readonly<{a:number;b:number}>;
export function rescueWindow(rows:readonly RescueRow[],focus?:Focus){
 return rows.filter(row=>row.fromMs>=dayStart&&row.fromMs<dayEnd&&
   (!focus||focus.a<focus.b&&row.fromMs<focus.b&&row.toMs>focus.a));
}

export function RubiRescueBrowser({loadAction,focus}:{
 loadAction:()=>Promise<readonly RescueRow[]|null>;focus?:Focus;
}){
 const [rows,setRows]=useState<readonly RescueRow[]|null|undefined>(undefined);
 const [busy,start]=useTransition();
 const [hour,setHour]=useState("");
 const open=rows!=null;
 const toggle=()=>{
  if(open){setRows(undefined);return;}
  start(async()=>{
   try{setRows(await loadAction());}catch{setRows(null);}
  });
 };
 const a=dayStart+Number(hour)*3600000;
 const window=focus??(hour===""?undefined:{a,b:a+3600000});
 return <div style={{minWidth:0,paddingBlock:8}}>
  <button type="button" className="panel-secondary-action" style={{minHeight:44,whiteSpace:"normal"}}
    aria-expanded={open} disabled={busy} onClick={toggle}>
   {busy?"Consultando vídeos…":open?"Fechar lista do Caixa":focus?"Consultar vídeos recuperados do Caixa neste trecho":"Consultar vídeos recuperados do Caixa de 31/12/2026"}
  </button>
  {rows===null&&!busy?<p role="alert">Não foi possível consultar os vídeos recuperados. Tente novamente.</p>:null}
  {open?<div>
   <p>Os vídeos são avulsos. A coincidência de horários não vincula uma visita a uma compra.</p>
   {!focus?<label>Horário de Brasília{" "}
    <select value={hour} onChange={event=>setHour(event.target.value)} style={{minHeight:44}}>
     <option value="">Todos os horários</option>
     {Array.from({length:24},(_,i)=><option key={i} value={i}>{String(i).padStart(2,"0")}h</option>)}
    </select>
   </label>:null}
   <RubiRescue key={hour} rows={rescueWindow(rows,window)}/>
  </div>:null}
 </div>;
}

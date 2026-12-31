"use client";
import {useActionState,useState} from "react";
import {recordPeriodReview} from "./review-action";
import {reviewDecisions,periodMovementBalance,type LinkedReview,type ReceiptChoice,type SaveResult} from "@/src/pdv-legal/rubi-human-review";
import {compareReviewedExit} from "@/src/lib/visit-measured-units";
import {formatMonitoringDateTime} from "@/src/lib/monitoring-display";

const messages:Record<SaveResult,string>={
 idle:"",saved:"Conferência salva.",invalid:"Confira a seleção e as quantidades. Use números inteiros de 0 a 9999.",
 conflict:"A conferência ou o relatório mudou. Recarregue a página antes de salvar.",
 claimed:"Um dos comprovantes já está vinculado a outro período. Recarregue para verificar.",
 unavailable:"Não foi possível confirmar a gravação. Recarregue para conferir o resultado.",
};
const money=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"});
const number=new Intl.NumberFormat("pt-BR",{maximumFractionDigits:3});
const stamp=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const channel=(r:ReceiptChoice)=>r.channel==="tef"?"Caixa":"Aplicativo";
const when=(r:ReceiptChoice)=>stamp.format(Date.parse(r.at));
const line=(item:ReceiptChoice["items"][number])=>number.format(Number(item.quantityMilli)*item.occurrences/1000)+" × "+item.name;
const description=(r:ReceiptChoice)=>[channel(r),when(r),money.format(Number(r.paidCents)/100)].join(" · ");
const plain=(s:string)=>s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");
const counters=[
 ["taken","Unidades retiradas das prateleiras"],
 ["returned","Unidades devolvidas às prateleiras"],
 ["units","Unidades observadas na saída"],
] as const;

function Receipt({receipt:r}:{receipt:ReceiptChoice}){
 return <span style={{minWidth:0,overflowWrap:"anywhere"}}>
  <strong>{description(r)}</strong>{r.claimed?" · Vinculado a outro período":null}<br/>{r.items.map(line).join(" · ")}
 </span>;
}

export function HumanPeriodReview({sessionId,part,value}:{sessionId:string;part:number;value:LinkedReview}){
 const [result,action,busy]=useActionState(recordPeriodReview,"idle" as SaveResult);
 const [choice,setChoice]=useState("");
 const [keys,setKeys]=useState(value.links);
 const [filter,setFilter]=useState("all");
 const [query,setQuery]=useState("");
 const [show,setShow]=useState(8);
 const [exitText,setExitText]=useState(value.units?.toString()??"");
 const canCount=choice==="checked"||choice==="recheck";
 const reload=result==="conflict"||result==="unavailable"||result==="claimed";
 const active=value.decision&&value.decision!=="reopened";
 const balance=periodMovementBalance(value);
 const saved=value.choices.filter(c=>value.links.includes(c.key));
 const selected=canCount?value.choices.filter(c=>keys.includes(c.key)):[];
 const tally=compareReviewedExit(value.units,saved,value.comparable);
 const eligible=compareReviewedExit(0,selected,true)!==null;
 const available=value.choices.filter(r=>!keys.includes(r.key)&&(filter==="all"||r.channel===filter)&&
   (!query.trim()||plain(description(r)+" "+r.items.map(line).join(" ")).includes(plain(query.trim()))));
 const remove=value.links.length>0&&!!choice&&!selected.length;
 const toggle=(key:string)=>setKeys(old=>old.includes(key)?old.filter(k=>k!==key):[...old,key]);
 const render=(r:ReceiptChoice,checked:boolean)=><label key={r.key} style={{display:"flex",gap:10,alignItems:"start",paddingBlock:8}}>
  <input type="checkbox" checked={checked} disabled={busy||reload||r.claimed||(!checked&&keys.length>=32)}
   onChange={()=>toggle(r.key)}/>
  <Receipt receipt={r}/>
 </label>;
 return <form action={action}>
  <input type="hidden" name="session" value={sessionId}/>
  <input type="hidden" name="part" value={part}/>
  <input type="hidden" name="source" value={value.source}/>
  <input type="hidden" name="version" value={value.version}/>
  <input type="hidden" name="linkVersion" value="yes"/>
  {value.changed?<p>As imagens ou o relatório mudaram. Confira novamente as quantidades e os comprovantes.</p>:null}
  {value.decision?<p><strong>{active?reviewDecisions[value.decision]:"Conferência reaberta"}</strong>
   {" · "}{formatMonitoringDateTime(value.recordedAt,"America/Sao_Paulo")}
   {counters.map(([name,label])=>value[name]!==null?<span key={name}> · {label} — {value[name]}</span>:null)}
   {balance!==null?<span> · Saldo de retiradas menos devoluções — {balance}</span>:null}
  </p>:null}
  {saved.length?<div aria-label="Conciliação salva">
   <h3>Comprovantes vinculados ao período</h3>
   {saved.map(r=><p key={r.key}><Receipt receipt={r}/></p>)}
   {tally?<p><strong>{tally.exit} na saída · {tally.paid} nos comprovantes</strong><br/>
    {tally.difference===0?"As quantidades coincidem. Confira também quais produtos aparecem nas imagens.":
     "Revisar diferença de "+Math.abs(tally.difference)+(Math.abs(tally.difference)===1?" unidade":" unidades")+
     (tally.difference>0?" a mais na saída.":" a mais nos comprovantes.")}</p>:
     <p>Vínculo registrado. A comparação por unidades depende da conferência da medida de cada produto.</p>}
  </div>:null}
  <p>Confira os trechos das duas câmeras. Registre os totais do período inteiro, sem repetir produtos entre trechos. A avaliação não altera vendas.</p>
  <div style={{display:"grid",gap:14,minWidth:0}}>
   <label style={{display:"grid",gap:6}}>Sua avaliação
    <select name="decision" required value={choice} onChange={e=>setChoice(e.target.value)} disabled={busy||reload}>
     <option value="">Selecione uma opção</option>
     {Object.entries(reviewDecisions).map(([id,label])=>id==="reopened"&&!active?null:<option key={id} value={id}>{label}</option>)}
    </select>
   </label>
   {canCount?<fieldset style={{display:"flex",gap:12,flexWrap:"wrap",minWidth:0}}>
    <legend>Contagem manual do período</legend>
    <p style={{width:"100%"}}>Deixe em branco quando houver dúvida. Use zero só quando confirmar a ausência de produtos. Para vincular um comprovante, informe a contagem na saída.</p>
    {counters.map(([name,label])=><label key={name} style={{display:"grid",gap:6}}>{label}
     <input type="text" name={name} inputMode="numeric" pattern="(?:0|[1-9][0-9]{0,3})" title="De 0 a 9999 unidades"
      {...(name==="units"?{value:exitText,onChange:(e:React.ChangeEvent<HTMLInputElement>)=>setExitText(e.target.value),required:selected.length>0}:{defaultValue:value[name]??""})}
      disabled={busy||reload}/>
    </label>)}
   </fieldset>:null}
   {canCount&&value.choices.length?<fieldset style={{minWidth:0}} disabled={busy||reload}>
    <legend>Relacionar compras à saída</legend>
    <p>Marque apenas os comprovantes que você conseguiu confirmar pelas imagens e pelo pedido. A compra no aplicativo pode ter ocorrido antes da retirada. O horário sozinho não identifica o comprador.</p>
    {selected.length?<div>
     <strong>Selecionados ({selected.length})</strong>
     {selected.map(r=><div key={r.key}>{render(r,true)}<input type="hidden" name="receipt" value={r.key}/></div>)}
    </div>:null}
    <details open={!saved.length}>
     <summary>Procurar comprovantes de vendas concluídas</summary>
     <div style={{display:"flex",gap:12,flexWrap:"wrap",paddingBlock:8}}>
      <label>Canal <select value={filter} onChange={e=>{setFilter(e.target.value);setShow(8);}}>
       <option value="all">Todos</option><option value="tef">Caixa</option><option value="ecommerce">Aplicativo</option>
      </select></label>
      <label>Buscar <input type="search" placeholder="Produto, hora ou valor" value={query} maxLength={100}
       onChange={e=>{setQuery(e.target.value);setShow(8);}}/></label>
     </div>
     {available.slice(0,show).map(r=>render(r,false))}
     {!available.length?<p>Nenhum outro comprovante foi encontrado neste filtro.</p>:null}
     {available.length>show?<button type="button" className="panel-secondary-action" onClick={()=>setShow(n=>n+12)}>Ver mais comprovantes</button>:null}
    </details>
    {selected.length?<div key={keys.join("-")+":"+exitText} style={{display:"grid",gap:10,paddingBlock:12}}>
     <label><input type="checkbox" name="confirmed" value="yes" required/> Conferi o vínculo de cada venda com esta saída e a retirada dos pedidos do aplicativo que selecionei.</label>
     {eligible?<label><input type="checkbox" name="comparable" value="yes"/> Conferi que cada unidade vendida corresponde a um produto físico. Comparar as quantidades ao salvar.</label>:
      <p>Há medidas fracionárias ou quantidades incompatíveis. É possível salvar o vínculo sem comparar unidades.</p>}
    </div>:null}
   </fieldset>:null}
   {active&&(choice==="unclear"||choice==="reopened")?<p>Ao salvar, as contagens anteriores deixarão de valer.</p>:null}
   {remove?<label><input type="checkbox" name="removeLinks" value="yes" required disabled={busy||reload}/> Desvincular os comprovantes anteriores e manter o histórico.</label>:null}
   <div><button type="submit" className="panel-secondary-action" disabled={!choice||busy||reload}>{busy?"Salvando…":"Salvar conferência"}</button></div>
  </div>
  <p role="status">{messages[result]}</p>
  {reload?<button type="button" className="panel-secondary-action" onClick={()=>window.location.reload()}>Recarregar</button>:null}
 </form>;
}

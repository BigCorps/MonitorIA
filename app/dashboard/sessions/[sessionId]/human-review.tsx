"use client";
import {useActionState,useState} from "react";
import {recordPeriodReview} from "./review-action";
import {reviewDecisions,periodMovementBalance,type HumanReview,type SaveResult} from "@/src/pdv-legal/rubi-human-review";
import {formatMonitoringDateTime} from "@/src/lib/monitoring-display";

const messages:Record<SaveResult,string>={
 idle:"",saved:"Conferência salva.",invalid:"Confira a avaliação e informe quantidades inteiras de 0 a 9999.",
 conflict:"A conferência ou os dados do período mudaram. Recarregue a página antes de salvar.",
 unavailable:"Não foi possível confirmar a gravação. Recarregue para conferir o resultado.",
};
export function HumanPeriodReview({sessionId,part,value}:{sessionId:string;part:number;value:HumanReview}){
 const [result,action,busy]=useActionState(recordPeriodReview,"idle" as SaveResult);
 const [choice,setChoice]=useState<string>("");
 const canCount=choice==="checked"||choice==="recheck";
 const reload=result==="conflict"||result==="unavailable";
 const active=value.decision&&value.decision!=="reopened";
 const balance=periodMovementBalance(value);
 const counters=[
  ["taken","Unidades retiradas das prateleiras"],
  ["returned","Unidades devolvidas às prateleiras"],
  ["units","Unidades observadas na saída"],
 ] as const;
 return <form action={action}>
  <input type="hidden" name="session" value={sessionId}/>
  <input type="hidden" name="part" value={part}/>
  <input type="hidden" name="source" value={value.source}/>
  <input type="hidden" name="version" value={value.version}/>
  {value.changed?<p>O período ou o relatório mudou. A avaliação anterior precisa de nova conferência.</p>:null}
  {value.decision?<p><strong>{active?reviewDecisions[value.decision]:"Conferência reaberta"}</strong>
   {" · "}{formatMonitoringDateTime(value.recordedAt,"America/Sao_Paulo")}
   {counters.map(([name,label])=>value[name]!==null?<span key={name}> · {label} — {value[name]}</span>:null)}
   {balance!==null?<span> · Saldo de retiradas menos devoluções — {balance}</span>:null}
  </p>:null}
  <p>Confira os trechos disponíveis nas duas câmeras. Registre os totais do período inteiro, sem repetir itens entre trechos. A avaliação não altera as vendas nem confirma pagamento.</p>
  <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"end"}}>
   <label style={{display:"grid",gap:6}}>Sua avaliação
    <select name="decision" required value={choice} onChange={e=>setChoice(e.target.value)} disabled={busy||reload}>
     <option value="">Selecione uma opção</option>
     {Object.entries(reviewDecisions).map(([id,label])=>id==="reopened"&&!active?null:<option key={id} value={id}>{label}</option>)}
    </select>
   </label>
   {canCount?<fieldset style={{display:"flex",gap:12,flexWrap:"wrap",minWidth:0}}>
    <legend>Contagem manual do período (opcional)</legend>
    <p style={{width:"100%"}}>Deixe em branco quando houver dúvida. Use zero quando confirmar que não houve movimento. Conte a saída pelas imagens, sem deduzir pelo saldo das prateleiras ou pela venda.</p>
    {counters.map(([name,label])=><label key={name} style={{display:"grid",gap:6}}>{label}
     <input type="text" name={name} inputMode="numeric" pattern="(?:0|[1-9][0-9]{0,3})" title="De 0 a 9999 unidades" defaultValue={value[name]??""} disabled={busy||reload}/>
    </label>)}
   </fieldset>:null}
   {active&&(choice==="unclear"||choice==="reopened")?<p>Ao salvar, as contagens anteriores deixarão de valer.</p>:null}
   <button type="submit" className="panel-secondary-action" disabled={!choice||busy||reload}>{busy?"Salvando…":"Salvar conferência"}</button>
  </div>
  <p role="status">{messages[result]}</p>
  {reload?<button type="button" className="panel-secondary-action" onClick={()=>window.location.reload()}>Recarregar</button>:null}
 </form>;
}

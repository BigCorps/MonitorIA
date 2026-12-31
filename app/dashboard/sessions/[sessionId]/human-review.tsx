"use client";
import {useActionState,useState} from "react";
import {recordPeriodReview} from "./review-action";
import {reviewDecisions,type HumanReview,type SaveResult} from "@/src/pdv-legal/rubi-human-review";
import {formatMonitoringDateTime} from "@/src/lib/monitoring-display";

const messages:Record<SaveResult,string>={
 idle:"",saved:"Conferência salva.",invalid:"Confira a opção e a quantidade informada.",
 conflict:"A conferência ou os dados do período mudaram. Recarregue a página antes de salvar.",
 unavailable:"Não foi possível confirmar a gravação. Recarregue para conferir o resultado.",
};
export function HumanPeriodReview({sessionId,part,value}:{sessionId:string;part:number;value:HumanReview}){
 const [result,action,busy]=useActionState(recordPeriodReview,"idle" as SaveResult);
 const [choice,setChoice]=useState<string>("");
 const canCount=choice==="checked"||choice==="recheck";
 const reload=result==="conflict"||result==="unavailable";
 const active=value.decision&&value.decision!=="reopened";
 return <form action={action}>
  <input type="hidden" name="session" value={sessionId}/>
  <input type="hidden" name="part" value={part}/>
  <input type="hidden" name="source" value={value.source}/>
  <input type="hidden" name="version" value={value.version}/>
  {value.changed?<p>O período ou o relatório mudou. A avaliação anterior precisa de nova conferência.</p>:null}
  {value.decision?<p><strong>{active?reviewDecisions[value.decision]:"Conferência reaberta"}</strong>
   {" · "}{formatMonitoringDateTime(value.recordedAt,"America/Sao_Paulo")}
   {value.units!==null?<span> · Produtos na saída segundo a conferência manual — {value.units}</span>:null}
  </p>:null}
  <p>A avaliação vale para todo o período. Confira os trechos disponíveis antes de registrar. A avaliação não altera as vendas nem confirma pagamento.</p>
  <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"end"}}>
   <label style={{display:"grid",gap:6}}>Sua avaliação
    <select name="decision" required value={choice} onChange={e=>setChoice(e.target.value)} disabled={busy||reload}>
     <option value="">Selecione uma opção</option>
     {Object.entries(reviewDecisions).map(([id,label])=>id==="reopened"&&!active?null:<option key={id} value={id}>{label}</option>)}
    </select>
   </label>
   {canCount?<label style={{display:"grid",gap:6}}>Produtos observados na saída (opcional)
    <input type="number" name="units" inputMode="numeric" min={0} max={9999} step={1} placeholder="Se houver dúvida, deixe em branco" disabled={busy}/>
   </label>:null}
   <button type="submit" className="panel-secondary-action" disabled={!choice||busy||reload}>{busy?"Salvando…":"Salvar conferência"}</button>
  </div>
  <p role="status">{messages[result]}</p>
  {reload?<button type="button" className="panel-secondary-action" onClick={()=>window.location.reload()}>Recarregar</button>:null}
 </form>;
}

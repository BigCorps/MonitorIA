"use client";
import {useActionState} from "react";
import {approveOfficialCheckout,type ApprovalState} from "./actions";

const initial:ApprovalState={status:"idle",message:""};
export function ApprovalForm({organizationId,targets}:{organizationId:string;targets:{id:string;label:string}[]}){
 const [state,action,pending]=useActionState(approveOfficialCheckout,initial);
 return <form action={action} style={{display:"grid",gap:12,maxWidth:620}}>
   <input type="hidden" name="organizationId" value={organizationId}/>
   <label>Local, câmera e zona do caixa <select name="target" required><option value="">Selecione o caixa</option>{targets.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
   <label>Código da filial <input name="branch" required inputMode="numeric" maxLength={10}/></label>
   <label>Referência da autorização formal <input name="reference" required minLength={8} maxLength={250}/></label>
   <label><input type="checkbox" name="authorized" value="yes" required/> Confirmo a autorização de leitura da API desta filial e a correspondência do caixa.</label>
   <button type="submit" disabled={pending||!targets.length}>{pending?"Salvando...":"Autorizar filial"}</button>
   {state.status!=="idle"?<p role="status">{state.message}</p>:null}
 </form>;
}

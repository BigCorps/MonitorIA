"use client";

import { useActionState } from "react";
import { issueDreamsAndroidPairingCode, type AndroidPairingState } from "./actions";

const initial: AndroidPairingState = {status:"idle",code:null,expiresAt:null,message:null};

export function DreamsAndroidPairingForm({ready}:{ready:boolean}) {
  const [state, action, pending] = useActionState(issueDreamsAndroidPairingCode,initial);
  return <section style={{border:"1px solid #ddd",borderRadius:12,padding:24,maxWidth:680}}>
    <h2>Dreams Foods — teste Android SK-210</h2>
    <p>Este código é exclusivo do caixa Ideal Life. Emitir o código não reinicia a VM, não altera o vínculo da câmera e não habilita IA paga.</p>
    <form action={action}>
      <button className="panel-primary-action" type="submit" disabled={!ready||pending}>{pending?"Emitindo...":"Gerar código temporário (15 minutos)"}</button>
    </form>
    {!ready&&<p role="alert">A autorização Android ainda não está ativa ou não corresponde à câmera da Dreams.</p>}
    {state.message&&<p role={state.status==="error"?"alert":"status"}>{state.message}</p>}
    {state.status==="issued"&&state.code&&<div style={{marginTop:16}}>
      <p><strong>Código para digitar no SK-210:</strong></p>
      <code style={{fontSize:"1.45rem",letterSpacing:1}}>{state.code}</code>
      <p>Válido até {state.expiresAt?new Date(state.expiresAt).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"—"} (Brasília).</p>
      <p><strong>Atenção:</strong> antes de digitar, concluir o corte monitorado do Agent Linux. Se a VM ainda estiver ativa, o Android recusará o vínculo por segurança.</p>
    </div>}
  </section>;
}

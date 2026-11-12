"use client";

import { useActionState } from "react";
import {
  issueEmersonVmPairingCode,
  type SupportPairingState,
} from "./actions";

const initialState: SupportPairingState = {
  status: "idle",
  code: null,
  expiresAt: null,
  message: null,
};

export function SupportPairingForm({ ready }: { ready: boolean }) {
  const [state, action, pending] = useActionState(issueEmersonVmPairingCode, initialState);
  return (
    <section style={{ border: "1px solid #ddd", borderRadius: 12, padding: 24, maxWidth: 680 }}>
      <h2>Vincular Agent da VM ao posto</h2>
      <p>
        Este código é exclusivo do novo local vazio da Meeting. Não altera a câmera
        posto1 e não substitui os Agents do escritório.
      </p>
      <form action={action}>
        <button className="panel-primary-action" type="submit" disabled={!ready || pending}>
          {pending ? "Emitindo..." : "Gerar código de pareamento (15 min)"}
        </button>
      </form>
      {!ready && <p role="alert">O local possui um Agent/câmera ou não está disponível. A emissão foi bloqueada.</p>}
      {state.message && <p role={state.status === "error" ? "alert" : "status"}>{state.message}</p>}
      {state.status === "issued" && state.code && (
        <div style={{ marginTop: 16 }}>
          <p><strong>Código de conexão:</strong></p>
          <code style={{ fontSize: "1.5rem", letterSpacing: 1 }}>{state.code}</code>
          <p>Válido até: {state.expiresAt ? new Date(state.expiresAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "—"} (Brasília).</p>
          <p>Na VM, como root, execute o Agent com MONITORIA_CONFIG_DIR=/var/lib/monitoria-emerson e escolha o comando <code>pair</code>. Digite o código quando solicitado.</p>
        </div>
      )}
    </section>
  );
}

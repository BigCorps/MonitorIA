"use client";
import { useActionState } from "react";
import { type PdvPilotActionState, savePdvLegalCredentials } from "./pdv-legal-actions";
import styles from "./integration-request.module.css";

const initialPdvPilotActionState: PdvPilotActionState = { status: "idle", message: "" };

export function PdvLegalCredentialsForm() {
  const [state, action, pending] = useActionState(savePdvLegalCredentials, initialPdvPilotActionState);
  return <form action={action} className={styles.pdvPilotForm} autoComplete="off">
    <p><strong>Dados de acesso ao PDV</strong> · somente administradores. Quando a conexão estiver pronta, as informações das vendas poderão aparecer no Monitoramento.</p>
    <label>API de integração <select name="provider" defaultValue="official">
      <option value="official">PDV Legal — API oficial</option>
      <option value="tabletcloud">TabletCloud — conexão antiga</option>
    </select></label>
    <label>Código da filial (API oficial) ou matriz (TabletCloud) <input name="code" autoComplete="off" required inputMode="numeric" maxLength={10} /></label>
    <label>Token API <input type="password" name="apiToken" autoComplete="new-password" required maxLength={400} /></label>
    <button type="submit" disabled={pending}>{pending ? "Validando..." : "Validar e salvar conexão"}</button>
    {state.status !== "idle" ? <p role="status" aria-live="polite">{state.message}</p> : null}
    {state.branches ? <div>
      {state.branches.length ? state.branches.map(branch => <p key={branch.code}>
        <strong>{branch.name}</strong> · {branch.terminalIds.length
          ? `${branch.terminalIds.length} terminal(is) confirmado(s) na amostra de vendas.`
          : "Nenhum terminal autorizado encontrado na amostra de vendas."}
      </p>) : <p>Nenhuma filial autorizada foi encontrada nesta conexão.</p>}
      <small>A amostra não representa todos os terminais cadastrados. A associação é feita em Câmeras.</small>
    </div> : null}
    <small className={styles.pdvPilotNote}>Para a API oficial, use o código e Token API da filial autorizada. Não utilize a senha master. A conexão anterior só muda após a validação de vendas.</small>
  </form>;
}

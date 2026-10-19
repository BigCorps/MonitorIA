"use client";
import { useActionState } from "react";
import { type PdvPilotActionState, savePdvLegalCredentials } from "./pdv-legal-actions";
import styles from "./integration-request.module.css";

const initialPdvPilotActionState: PdvPilotActionState = { status: "idle", message: "" };

export function PdvLegalCredentialsForm() {
  const [state, action, pending] = useActionState(savePdvLegalCredentials, initialPdvPilotActionState);
  return <form action={action} className={styles.pdvPilotForm} autoComplete="off">
    <p><strong>Credenciais da integração</strong> · somente administradores. Quando liberada, a validação consulta apenas dados de leitura. Sincronização automática, cobrança e avisos permanecem desligados.</p>
    <label>Código da matriz <input name="code" autoComplete="off" required inputMode="numeric" maxLength={10} /></label>
    <label>Token API <input type="password" name="apiToken" autoComplete="new-password" required maxLength={400} /></label>
    <button type="submit" disabled={pending}>{pending ? "Salvando..." : "Salvar conexão desativada"}</button>
    {state.status !== "idle" ? <p role="status" aria-live="polite">{state.message}</p> : null}
    {state.branches ? <div>
      {state.branches.length ? state.branches.map(branch => <p key={branch.code}>
        <strong>{branch.name}</strong> · {branch.terminalIds.length
          ? `${branch.terminalIds.length} terminal(is) confirmado(s) na amostra de vendas.`
          : "Nenhum terminal autorizado encontrado na amostra de vendas."}
      </p>) : <p>Nenhuma filial autorizada foi encontrada nesta conexão.</p>}
      <small>A amostra não representa todos os terminais cadastrados. A associação é feita em Câmeras.</small>
    </div> : null}
    <small className={styles.pdvPilotNote}>Não utilize o login principal da Dreams Food. Prefira credencial exclusiva e somente informe dados em ambiente homologado.</small>
  </form>;
}

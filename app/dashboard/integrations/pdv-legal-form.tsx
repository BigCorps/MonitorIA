"use client";
import { useActionState } from "react";
import { type PdvPilotActionState, savePdvLegalCredentials } from "./pdv-legal-actions";
import styles from "./integration-request.module.css";

const initialPdvPilotActionState: PdvPilotActionState = { status: "idle", message: "" };

export function PdvLegalCredentialsForm() {
  const [state, action, pending] = useActionState(savePdvLegalCredentials, initialPdvPilotActionState);
  return <form action={action} className={styles.pdvPilotForm} autoComplete="off">
    <p><strong>Credenciais da integração</strong> · somente administradores. O cadastro não inicia consultas, cobrança ou avisos.</p>
    <label>Código da API <input name="code" autoComplete="off" required maxLength={400} /></label>
    <label>Token API <input type="password" name="apiToken" autoComplete="new-password" required maxLength={400} /></label>
    <label>Client ID / cabeçalho clientid <input name="clientId" autoComplete="off" required maxLength={400} /></label>
    <label>Referência da autorização escrita <input name="authorizationReference" required minLength={8} maxLength={250} placeholder="Número ou referência do documento assinado" /></label>
    <button type="submit" disabled={pending}>{pending ? "Salvando..." : "Salvar conexão desativada"}</button>
    {state.status !== "idle" ? <p role="status" aria-live="polite">{state.message}</p> : null}
    <small className={styles.pdvPilotNote}>Não utilize o login principal da Dreams Food. Prefira credencial exclusiva e somente informe dados em ambiente homologado.</small>
  </form>;
}

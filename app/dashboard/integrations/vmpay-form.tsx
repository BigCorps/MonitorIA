"use client";

import { useActionState } from "react";
import { manageVmpayCredential, type VmpayActionState } from "./vmpay-actions";
import styles from "./integration-request.module.css";

const initial: VmpayActionState = { status: "idle", message: "" };

export function VmpayCredentialForm({ configured }: { configured: boolean }) {
  const [state, action, pending] = useActionState(manageVmpayCredential, initial);
  return <>
    <p className={styles.pdvPilotStatus}>{configured ? "Chave cadastrada · Aguardando validação" : "Aguardando chave de API"}</p>
    <form action={action} className={styles.pdvPilotForm} autoComplete="off">
      <input type="hidden" name="intent" value="save" />
      <label>Chave de API do VMpay
        <input type="password" name="apiKey" autoComplete="new-password"
          maxLength={2048} spellCheck={false} autoCapitalize="none" required disabled={pending} />
      </label>
      <button type="submit" disabled={pending}>{pending ? "Salvando..." : configured ? "Substituir chave" : "Salvar chave com segurança"}</button>
      <small className={styles.pdvPilotNote}>A chave fica protegida e não será exibida novamente. Não envie por WhatsApp, e-mail ou captura de tela.</small>
    </form>
    {configured ? <form action={action} className={styles.pdvPilotForm}>
      <input type="hidden" name="intent" value="remove" />
      <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input type="checkbox" name="confirmRemoval" value="yes" required disabled={pending}
          style={{ width: 18, minHeight: 18 }} />
        Confirmo que desejo remover a chave cadastrada.
      </label>
      <button type="submit" disabled={pending}>Remover chave</button>
    </form> : null}
    {state.status !== "idle" ? <p role="status" aria-live="polite">{state.message}</p> : null}
  </>;
}

"use client";

import { useActionState } from "react";
import styles from "../protect.module.css";
import { manageProtectPairing } from "./actions";

export function PairingForm({ organizationId, sites }: {
  organizationId: string;
  sites: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState(manageProtectPairing, {});
  const pairedSite = sites.find(site => site.id === state.siteId);
  return <section className={styles.section}>
    <h2>Conectar um computador Windows</h2>
    <p>No computador do estabelecimento, abra o aplicativo Protect e clique em <strong>Conectar local</strong>. Gere o código abaixo e cole no aplicativo em até dez minutos.</p>
    <form action={action}>
      <fieldset disabled={pending} className={styles.card}>
        <input type="hidden" name="organization_id" value={organizationId} />
        <label className={styles.field}>Estabelecimento
          <select name="site_id" required defaultValue={sites.length === 1 ? sites[0].id : ""}>
            <option value="" disabled>Escolha o estabelecimento</option>
            {sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </label>
        <button className={styles.primary} type="submit" name="operation" value="issue">
          {pending ? "Aguarde…" : "Gerar código do Protect"}
        </button>
        <details>
          <summary>Trocar o computador do Protect</summary>
          <p>Ao desvincular, o computador atual perde a autorização de monitoramento Protect para o estabelecimento selecionado.</p>
          <button type="submit" name="operation" value="revoke">Desvincular instalação Protect</button>
        </details>
      </fieldset>
    </form>
    <div role="status" aria-atomic="true">
      {!pending && state.message && <p className={styles.notice}>{state.message}</p>}
      {!pending && pairedSite && state.code && state.expiresAt && <p className={styles.notice}>
        <strong>Código de uso único para {pairedSite.name}</strong>{" "}<code>{state.code}</code>{" "}
        · válido até <time dateTime={state.expiresAt}>{new Intl.DateTimeFormat("pt-BR", {
          timeStyle: "short", timeZone: "America/Sao_Paulo",
        }).format(new Date(state.expiresAt))}</time> (horário de Brasília).
      </p>}
    </div>
  </section>;
}

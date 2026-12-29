"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import admin from "../admin.module.css";
import { issueUploadCode, revokeUploadGrant } from "./actions";
import styles from "./manage.module.css";

const uploadUrl = "https://monitoria.cam/relatorios/enviar";
const dates = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "medium",
});

type Grant = { id: string; created_at: string; redeemed_at: string | null; expires_at: string };
type Issued = { id: string; code: string; expiresAt: string };

export function ManageUploads({ grants }: { grants: Grant[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [issued, setIssued] = useState<Issued | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const visible = issued && grants.some(g => g.id === issued.id && !g.redeemed_at);

  useEffect(() => {
    if (!issued) return;
    const timer = window.setTimeout(() => {
      setIssued(null);
      setNotice("");
      router.refresh();
    }, Math.max(0, Date.parse(issued.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [issued, router]);

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(label + " copiado.");
    } catch {
      setNotice("Selecione o texto e copie manualmente.");
    }
  }

  function issue() {
    setError("");
    setNotice("");
    start(async () => {
      const result = await issueUploadCode();
      if ("error" in result) setError(result.error);
      else setIssued(result);
    });
  }

  function revoke(grant: Grant) {
    const prompt = grant.redeemed_at
      ? "Revogar a sessão? Será necessário outro código para voltar a enviar relatórios."
      : "Cancelar este código de uso único?";
    if (!window.confirm(prompt)) return;
    setError("");
    setNotice("");
    start(async () => {
      const result = await revokeUploadGrant(grant.id);
      if ("error" in result) setError(result.error);
      else {
        if (issued?.id === grant.id) setIssued(null);
        setNotice(grant.redeemed_at ? "Sessão revogada." : "Código cancelado.");
      }
    });
  }

  return (
    <div className={styles.layout} aria-busy={pending}>
      <section className={admin.panel}>
        <header className={admin.panelHeader}><h2>Autorizar um navegador</h2></header>
        <div className={styles.content}>
          <p>Envie este endereço ao responsável. Ele deve abrir a página em outro navegador, sem a sua conta administrativa.</p>
          <div className={styles.row}>
            <span className={styles.address}>{uploadUrl}</span>
            <button className={styles.button} onClick={() => copy(uploadUrl, "Link")}>Copiar link</button>
          </div>
          <p>Gere um código e compartilhe em particular. O responsável tem <strong>10 minutos</strong> para inseri-lo na página. Cada código só funciona uma vez.</p>
          {issued && visible ? (
            <div className={styles.codeBox} data-clarity-mask="true">
              <div className={styles.row}>
                <code>{issued.code}</code>
                <button className={styles.primary} onClick={() => copy(issued.code, "Código")}>Copiar código</button>
              </div>
              <p>Válido até {dates.format(new Date(issued.expiresAt))} (Brasília). Se sair da página, você não poderá consultá-lo novamente.</p>
              <button className={styles.button} onClick={() => { setIssued(null); setNotice(""); }}>Ocultar código</button>
            </div>
          ) : (
            <button className={styles.primary} disabled={pending} onClick={issue}>Gerar código de uso único</button>
          )}
          <div role="status" className={styles.notice}>{notice}</div>
          {error && <div className={styles.error} role="alert">{error}</div>}
        </div>
      </section>

      <section className={admin.panel}>
        <header className={admin.panelHeader}>
          <div>
            <h2>Acessos que concedi</h2>
            <div className={styles.caption}>Códigos pendentes e sessões ativas. Horário de Brasília.</div>
          </div>
          <button className={styles.button} disabled={pending} onClick={() => start(() => router.refresh())}>Atualizar</button>
        </header>
        {!grants.length ? (
          <div className={styles.content}><p>Você não tem códigos pendentes nem sessões ativas.</p></div>
        ) : (
          <ul className={styles.list}>
            {grants.map(grant => (
              <li className={styles.row} key={grant.id}>
                <div className={styles.details}>
                  <div>
                    <span className={admin.statusBadge + " " + (grant.redeemed_at ? admin.statusHealthy : admin.statusWarning)}>
                      {grant.redeemed_at ? "Sessão ativa" : "Código pendente"}
                    </span>
                    {issued?.id === grant.id && <strong> · Último código gerado</strong>}
                  </div>
                  <span>Gerado em {dates.format(new Date(grant.created_at))}</span>
                  {grant.redeemed_at && <span>Ativado em {dates.format(new Date(grant.redeemed_at))}</span>}
                  <span>Expira em {dates.format(new Date(grant.expires_at))}</span>
                </div>
                <button className={styles.danger} disabled={pending} onClick={() => revoke(grant)}>
                  {grant.redeemed_at ? "Revogar sessão" : "Cancelar código"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

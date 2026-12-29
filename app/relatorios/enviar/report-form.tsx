"use client";

import { useState, type FormEvent } from "react";
import { SalesCsvDropzone } from "@/app/dashboard/integrations/sales-csv-dropzone";
import styles from "./report.module.css";

type Access = { expiresAt: string; targets: { id: string; label: string }[] };
type Result = {
  date: string; published: number; existing: number; unpaid: number; outsideScope: number;
};
const path = "/relatorios/enviar";
const shortDate = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });

export function ReportForm({ access }: { access: Access | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [id, setId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const target = access?.targets.find(item => item.id === id);

  function selectFile(next: File | null) {
    setFile(next);
    setError("");
    setResult(null);
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    if (access && (!file || !target)) return;
    const body = new FormData();
    if (file && target) {
      body.set("module", target.id);
      body.set("file", file);
    }
    await request(access ? "/arquivo" : "/acesso", "POST", access ? body : String(data.get("code")).trim());
  }

  async function request(route: string, method: string, body?: BodyInit) {
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const response = await fetch(path + route, { method, body, cache: "no-store" });
      const data = await response.json();
      if (!response.ok) {
        setError(data.message || "Confira os dados e tente novamente.");
      } else if (route === "/acesso") {
        window.location.replace(path);
        return;
      } else {
        setResult(data);
        setFile(null);
      }
    } catch {
      setError("Não foi possível confirmar a operação. Confira sua conexão e atualize a página.");
    }
    setBusy(false);
  }

  return (
    <>
      <h1>{access ? "Enviar relatório" : "Autorizar este navegador"}</h1>
      <form className={styles.form} onSubmit={send} aria-busy={busy}>
        {access ? access.targets.length ? (
          <>
            <p>Escolha a unidade e envie o relatório completo de transações com itens de um dia já encerrado.</p>
            <label>Cliente e unidade
              <select required value={id} disabled={busy} onChange={event => { setId(event.target.value); selectFile(null); }}>
                <option value="">Selecione a unidade</option>
                {access.targets.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </label>
            <SalesCsvDropzone file={file} disabled={busy || !target} onSelect={selectFile}
              onError={message => { selectFile(null); setError(message); }} />
            <button type="submit" className={styles.primary} disabled={busy || !file || !target}>
              {busy ? "Importando…" : "Enviar relatório"}
            </button>
          </>
        ) : (
          <p>Nenhuma unidade disponível para envio. Confirme a integração com o administrador.</p>
        ) : (
          <>
            <p>Insira o código de uso único gerado pelo administrador da MonitorIA. Você tem 10 minutos para usá-lo.</p>
            <label>Código de acesso
              <input name="code" type="password" required minLength={24} maxLength={24} autoComplete="one-time-code"
                spellCheck={false} autoCapitalize="none" disabled={busy} placeholder="Cole o código aqui" />
            </label>
            <button className={styles.primary} type="submit" disabled={busy}>{busy ? "Verificando…" : "Ativar acesso"}</button>
          </>
        )}
        {error && <div className={styles.error} role="alert">{error}</div>}
        {result && target && (
          <div role="status" className={styles.success}>
            <strong>Relatório recebido · {result.date.split("-").reverse().join("/")}</strong>
            <p>{target.label}</p>
            <dl>
              <div><dt>Novas vendas no painel</dt><dd>{result.published}</dd></div>
              <div><dt>Registros já recebidos</dt><dd>{result.existing}</dd></div>
              <div><dt>Sem pagamento confirmado</dt><dd>{result.unpaid}</dd></div>
              <div><dt>Fora do período autorizado</dt><dd>{result.outsideScope}</dd></div>
            </dl>
          </div>
        )}
      </form>
      {access && (
        <footer className={styles.session}>
          <span>Acesso até {shortDate.format(new Date(access.expiresAt))} (Brasília)</span>
          <button type="button" disabled={busy} onClick={() => {
            if (window.confirm("Encerrar este acesso? Será preciso um novo código para voltar a enviar arquivos.")) {
              void request("/acesso", "DELETE");
            }
          }}>Encerrar acesso</button>
        </footer>
      )}
    </>
  );
}

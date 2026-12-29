"use client";
import { useState } from "react";
import styles from "./touchpay-form.module.css";

export function LinvixCheck({
  sites,
  yesterday,
}: {
  sites: { id: string; name: string }[];
  yesterday: string;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  async function check(form: HTMLFormElement) {
    const body = new FormData(form);
    const site = sites.find((s) => s.id === body.get("siteId"));
    if (!site || busy) return;
    setBusy(true);
    setNote("");
    try {
      const response = await fetch("/api/integrations/linvix-check", {
        method: "POST",
        body,
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) {
        setNote(data.message);
        return;
      }
      const amount = (data.totalCents / 100).toLocaleString("pt-BR", {
        style: "currency",
        currency: "BRL",
      });
      setNote(
        [
          site.name,
          data.day.split("-").reverse().join("/"),
          data.saleCount + " vendas",
          data.lineCount + " linhas",
          data.unitCount.toLocaleString("pt-BR") + " unidades",
          amount,
          "Totais conferidos. Nenhuma venda foi importada.",
        ].join(" · "),
      );
    } catch {
      setNote("Não foi possível conferir esse arquivo. Tente novamente.");
    } finally {
      form.reset();
      setBusy(false);
    }
  }
  return (
    <div className={styles.root}>
      <p>
        Selecione a unidade de origem. O relatório não identifica a loja de forma segura. Esta conferência
        não salva o arquivo nem ativa as câmeras.
      </p>
      <form
        method="post"
        onChange={() => setNote("")}
        onSubmit={(e) => {
          e.preventDefault();
          void check(e.currentTarget);
        }}
      >
        <div className={styles.fields}>
          <label>
            Unidade na MonitorIA
            <select name="siteId" required defaultValue="" disabled={busy}>
              <option value="">Selecione a unidade</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Dia encerrado
            <input
              type="date"
              name="day"
              max={yesterday}
              defaultValue={yesterday}
              required
              disabled={busy}
            />
          </label>
          <label>
            Excel 1004 de um dia, até 750 KB
            <input type="file" name="file" required accept=".xlsx" disabled={busy} />
          </label>
        </div>
        <div className={styles.actions}>
          <button type="submit" className={styles.primary} disabled={busy}>
            Conferir relatório
          </button>
        </div>
      </form>
      <div role="status">{busy ? "Conferindo o arquivo…" : note}</div>
    </div>
  );
}

"use client";

import { useState } from "react";
import styles from "./event-export.module.css";
import disclosureStyles from "./mobile-disclosure.module.css";
import { useDashboardSourceContext } from "../dashboard-source-context";
import { allSourcesLabel, sourceCollectionLabel } from "@/src/lib/source-mode";

type Props = {
  filters: {
    from: string;
    to: string;
    site: string;
    camera: string;
    type: string;
    review: string;
  };
  total: number;
  includeFiscal?: boolean;
  multiCameraSelection?: boolean;
  disabledReason?: string | null;
};

function exportUrl(
  filters: Props["filters"],
  format: "md" | "json",
  download: boolean,
  includeFiscal=false,
) {
  const params = new URLSearchParams({
    ...filters,
    format,
    download: download ? "1" : "0",
    ...(includeFiscal&&format==="json"?{include_fiscal:"1"}:{}),
  });
  return `/api/events/export?${params.toString()}`;
}

export function EventExportButtons({
  filters,
  total,
  includeFiscal=false,
  multiCameraSelection = false,
  disabledReason = null,
}: Props) {
  const { mode } = useDashboardSourceContext();
  const allLabel = allSourcesLabel(mode);
  const singularLabel =
    sourceCollectionLabel(mode) === "Ambientes"
      ? "um ambiente"
      : sourceCollectionLabel(mode) === "Fontes"
        ? "uma fonte"
        : "uma câmera";
  const pluralLabel = sourceCollectionLabel(mode).toLowerCase();
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);

  async function copy(format: "md" | "json") {
    if (disabledReason) {
      setStatus(disabledReason);
      return;
    }
    if (multiCameraSelection) {
      setStatus(`Para exportar, use ${allLabel} ou selecione apenas ${singularLabel}.`);
      return;
    }

    setPending(true);
    setStatus("");
    try {
      const response = await fetch(
        exportUrl(filters, format, false,includeFiscal),
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error("export_failed");
      await navigator.clipboard.writeText(await response.text());
      setStatus(
        `${format === "md" ? "Markdown" : "JSON"} copiado.`,
      );
    } catch {
      setStatus("Não foi possível copiar a exportação.");
    } finally {
      setPending(false);
    }
  }

  function download(format: "md" | "json") {
    if (disabledReason) {
      setStatus(disabledReason);
      return;
    }
    if (multiCameraSelection) {
      setStatus(`Para exportar, use ${allLabel} ou selecione apenas ${singularLabel}.`);
      return;
    }
    window.location.href = exportUrl(filters, format, true,includeFiscal);
  }

  return (
    <details className={disclosureStyles.disclosure}>
      <summary className={disclosureStyles.summary}>
        <span className={disclosureStyles.summaryCopy}>
          <span>EXPORTAR PERÍODO</span>
          <strong>
            {includeFiscal?"Baixar registros do período em JSON ou Markdown":`${total} acontecimento${total===1?"":"s"} em Markdown ou JSON`}
          </strong>
          <small>
            {disabledReason
              ? disabledReason
              : multiCameraSelection
                ? `${pluralLabel.charAt(0).toUpperCase() + pluralLabel.slice(1)} podem ser consultadas em conjunto na tela; para exportar, use ${allLabel} ou selecione apenas ${singularLabel}`
                : "Toque para ver as opções de copiar e baixar"}
          </small>
        </span>
        <span
          className={disclosureStyles.chevron}
          aria-hidden="true"
        >
          ⌄
        </span>
      </summary>

      <div className={disclosureStyles.content}>
        <section
          className={`${styles.shell} ${disclosureStyles.exportShell}`}
        >
          <div className={styles.icon} aria-hidden="true">
            ⇩
          </div>
          <div className={styles.copy}>
            <span>EXPORTAR O PERÍODO SELECIONADO</span>
            <strong>
              {includeFiscal?"Baixar registros do período em JSON ou Markdown":`${total} acontecimento${total===1?"":"s"} em Markdown ou JSON`}
            </strong>
            <p>
              {includeFiscal?"O JSON inclui acontecimentos e vendas autorizadas (quando disponíveis) do período, local e câmera selecionados. Markdown mantém o relatório de acontecimentos. O arquivo é gerado somente ao solicitar.":"Inclui os resultados visíveis do período e os indicadores estimados para uso em relatórios, integrações ou outras IAs."}
            </p>
            {status ? <small>{status}</small> : null}
          </div>
          <div className={styles.actions}>
            <button
              type="button"
              disabled={pending || multiCameraSelection || Boolean(disabledReason)}
              onClick={() => void copy("md")}
            >
              Copiar Markdown
            </button>
            <button
              type="button"
              disabled={pending || multiCameraSelection || Boolean(disabledReason)}
              onClick={() => void copy("json")}
            >
              Copiar JSON
            </button>
            <button
              type="button"
              disabled={multiCameraSelection || Boolean(disabledReason)}
              onClick={() => download("md")}
            >
              Baixar .md
            </button>
            <button
              type="button"
              disabled={multiCameraSelection || Boolean(disabledReason)}
              onClick={() => download("json")}
            >
              Baixar .json
            </button>
          </div>
        </section>
      </div>
    </details>
  );
}

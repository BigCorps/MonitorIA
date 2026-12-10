"use client";

import { useState } from "react";
import { z } from "zod";
import { historyExport, historyVersion, replayMatches, replayReport, reviewModes, verdicts, type HistoryCase } from "@/src/inference-lab/contract";
import styles from "./history.module.css";

type EventCard = { eventId: string; startedAt: string; kind: string; engine: string; headline: string | null; recommended: boolean };
type Review = { verdict: string; omitted: string; incorrect: string };
const label = { reference: "Histórico", deterministic: "Inference", qwen: "Qwen" };
const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

function download(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function HistoryComparison({ organizationId, events }: { organizationId: string; events: EventCard[] }) {
  const [selected, setSelected] = useState<string[]>(() => events.filter((event) => event.recommended).map((event) => event.eventId));
  const [cases, setCases] = useState<HistoryCase[]>([]);
  const [sha, setSha] = useState("");
  const [report, setReport] = useState<z.infer<typeof replayReport> | null>(null);
  const [reviews, setReviews] = useState<Record<string, Review>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function openManifest(text: string) {
    const manifest = historyExport.parse(JSON.parse(text));
    if (manifest.organizationId !== organizationId) throw new Error("export_scope");
    const checksum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    setSha(Array.from(new Uint8Array(checksum), (value) => value.toString(16).padStart(2, "0")).join(""));
    setCases(manifest.cases as HistoryCase[]);
    setReport(null);
    setReviews({});
  }

  async function loadManifest(file: File | undefined) {
    if (!file) return;
    try {
      if (file.size > 33_000_000) throw new Error("manifest_size");
      await openManifest(await file.text());
      setMessage("Lote carregado nesta sessão.");
    } catch {
      setMessage("O arquivo precisa conter um lote válido desta organização.");
    }
  }

  async function exportCases() {
    setMessage("");
    setBusy(true);
    try {
      const batch: HistoryCase[] = [];
      let unavailable = 0;
      for (const eventId of selected) {
        const response = await fetch(`/api/vip/inference-history?event=${encodeURIComponent(eventId)}`, { cache: "no-store" });
        if (response.status === 404 || response.status === 413) {
          unavailable++;
          continue;
        }
        if (!response.ok) throw new Error("export_unavailable");
        const item: HistoryCase = await response.json();
        if (item.frames.length || item.clip) batch.push(item);
        else unavailable++;
      }
      if (!batch.length) {
        setMessage("Nenhum dos acontecimentos selecionados tem evidência disponível para exportar.");
        return;
      }
      const text = JSON.stringify({ schemaVersion: historyVersion, organizationId, cases: batch });
      await openManifest(text);
      download(text, "monitoria-evidencias-historicas.json");
      setMessage(`Lote privado exportado com ${batch.length} acontecimento(s).${unavailable ? ` ${unavailable} sem evidência disponível.` : ""}`);
    } catch {
      setMessage("A exportação ficou indisponível. Confira o acesso e tente com menos acontecimentos.");
    } finally {
      setBusy(false);
    }
  }

  async function loadReport(file: File | undefined) {
    if (!file) return;
    try {
      if (file.size > 4_000_000) throw new Error("report_size");
      const candidate = replayReport.parse(JSON.parse(await file.text()));
      if (!replayMatches(candidate, { organizationId, cases }, sha)) throw new Error("report_scope");
      setReport(candidate);
      setMessage("Relatório local associado ao lote aberto.");
    } catch {
      setMessage("O relatório precisa corresponder ao lote aberto nesta página.");
    }
  }

  function setReview(id: string, mode: string, field: keyof Review, value: string) {
    const key = `${id}/${mode}`;
    setReviews((current) => ({ ...current, [key]: { ...(current[key] ?? { verdict: "", omitted: "", incorrect: "" }), [field]: value } }));
  }

  return (
    <>
      <section className={styles.panel}>
        <h2>Escolher acontecimentos</h2>
        <p>Selecione até oito acontecimentos. Luna e Ling aparecem somente quando existe uma análise histórica atribuída a esses modelos.</p>
        <div className={styles.selection}>
          {events.map((event) => <label key={event.eventId}>
            <input type="checkbox" checked={selected.includes(event.eventId)}
              disabled={busy || selected.length === 8 && !selected.includes(event.eventId)}
              onChange={({ currentTarget }) => {
                const checked = currentTarget.checked;
                setSelected((current) => checked ? [...current, event.eventId] : current.filter((id) => id !== event.eventId));
              }} />
            <span><strong>{event.headline || event.kind}</strong><small>{dateFormat.format(new Date(event.startedAt))} · {event.engine}{event.recommended ? " · amostra inicial" : ""}</small></span>
          </label>)}
        </div>
        {events.length === 0 && <p>Não há acontecimentos históricos elegíveis disponíveis.</p>}
        <button type="button" disabled={busy || !selected.length} onClick={() => void exportCases()}>{busy ? "Preparando…" : "Exportar para o Inference"}</button>
        <label className={styles.upload}>Reabrir lote exportado
          <input type="file" accept=".json,application/json" onChange={(event) => void loadManifest(event.target.files?.[0])} />
        </label>
        {cases.length > 0 && <label className={styles.upload}>Importar relatório do Inference
          <input type="file" accept=".json,application/json" onChange={(event) => void loadReport(event.target.files?.[0])} />
        </label>}
        {message && <p role="status">{message}</p>}
      </section>

      {cases.map((item) => {
        const local = report?.cases.find((entry) => entry.eventId === item.eventId);
        const result = local?.inference;
        return <article key={item.eventId} className={styles.panel}>
          <h2>{item.kind} · {dateFormat.format(new Date(item.startedAt))}</h2>
          <div className={styles.frames}>
            {item.frames.map((frame) => <figure key={frame.assetId}>
              {/* Os bytes são da exportação autorizada da própria organização. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img alt="Quadro original do acontecimento" src={`data:${frame.mimeType};base64,${frame.base64}`} />
              <figcaption>{dateFormat.format(new Date(frame.capturedAt))}</figcaption>
            </figure>)}
          </div>
          {item.clip && <a href={`/api/vip/inference-history?event=${item.eventId}&clip=${item.clip.assetId}`} download={`${item.eventId}.mp4`}>Abrir clipe preservado</a>}
          {!item.frames.length && !item.clip && <p>Evidência disponível insuficiente para reprocessamento.</p>}
          {item.missingAssets > 0 && <p>Algumas evidências registradas ficaram indisponíveis.</p>}
          <div className={styles.comparison}>
            <div><h3>{item.reference.engine} · histórico</h3>
              <p>{item.reference.latencyMs === null ? "Latência indisponível" : `${item.reference.latencyMs} ms`}</p>
              <p>{item.reference.estimatedCostUsd === null ? "Custo histórico indisponível" : `Custo estimado US$ ${item.reference.estimatedCostUsd.toFixed(6)}`}</p>
              <details><summary>JSON original</summary><pre>{JSON.stringify(item.reference.analysis, null, 2)}</pre></details>
            </div>
            <div><h3>Inference · determinístico</h3>
              {local && <p>{local.status} · {local.firstObservedMs ?? "—"} ms até o primeiro resultado observado</p>}
              {local?.duplicateEvidenceFrames ? <p>{local.duplicateEvidenceFrames} registro(s) idêntico(s) da mesma captura removido(s) do replay.</p> : null}
              {local?.evidenceError === "historical_capture_timestamp_conflict" && <p>Imagens diferentes com o mesmo horário de captura. Continuidade inconclusiva.</p>}
              {result ? <pre>{JSON.stringify({ acontecimentos: result.operationEvents, pessoas: result.observedPeople, veículos: result.observedVehicles, cobertura: result.coverage, limitações: result.limitations }, null, 2)}</pre> : <p>Resultado experimental pendente.</p>}
            </div>
            <div><h3>Qwen · complemento</h3>
              {local?.elapsedMs !== undefined && <p>{local.elapsedMs} ms no total · {local.cpuSeconds ?? "—"} s de CPU · {local.peakProcessRssBytes === undefined ? "—" : Math.round(local.peakProcessRssBytes / 1048576)} MiB de pico RSS</p>}
              {result?.multimodal ? <pre>{JSON.stringify(result.multimodal, null, 2)}</pre> : <p>Complemento indisponível neste lote.</p>}
            </div>
          </div>
          <h3>Revisão humana</h3>
          <div className={styles.comparison}>
            {reviewModes.map((mode) => {
              const review = reviews[`${item.eventId}/${mode}`];
              const disabled = mode === "qwen" ? !result?.multimodal : mode === "deterministic" ? !result : false;
              return <fieldset key={mode} disabled={disabled}>
                <legend>{label[mode]}</legend>
                <label>Veredito<select value={review?.verdict ?? ""} onChange={(e) => setReview(item.eventId, mode, "verdict", e.target.value)}><option value="">Pendente</option>{verdicts.map((value) => <option key={value}>{value}</option>)}</select></label>
                <label>Informações ausentes<textarea maxLength={2000} value={review?.omitted ?? ""} onChange={(e) => setReview(item.eventId, mode, "omitted", e.target.value)} /></label>
                <label>Informações incorretas<textarea maxLength={2000} value={review?.incorrect ?? ""} onChange={(e) => setReview(item.eventId, mode, "incorrect", e.target.value)} /></label>
              </fieldset>;
            })}
          </div>
        </article>;
      })}
      {Object.values(reviews).some((review) => review.verdict) &&
        <button type="button" onClick={() => download(JSON.stringify({ manifestSha256: sha, organizationId, reviews }, null, 2), "monitoria-revisao-humana.json")}>Exportar a revisão humana</button>}
    </>
  );
}

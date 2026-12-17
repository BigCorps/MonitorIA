"use client";
import { useEffect, useState } from "react";
import styles from "./indicacao.module.css";

export function PartnerLinkCopy({ path, production }: { path: string; production: boolean }) {
  const [url, setUrl] = useState(production ? "https://monitoria.cam" + path : path);
  const [status, setStatus] = useState("");
  useEffect(() => { if (!production) setUrl(new URL(path, window.location.origin).href); }, [path, production]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setStatus("Link copiado.");
    } catch {
      setStatus("Não foi possível copiar. Selecione o endereço e copie manualmente.");
    }
  }
  async function share() {
    if (typeof navigator.share !== "function") { await copy(); return; }
    try { await navigator.share({ title: "Conheça a MonitorIA", text: "Conheça a MonitorIA: inteligência artificial para suas câmeras.", url }); }
    catch (error) { if (!(error instanceof DOMException && error.name === "AbortError")) await copy(); }
  }
  return <div className={styles.copyField}>
    <label>Endereço de indicação<input type="url" readOnly value={url} onFocus={event => event.currentTarget.select()} /></label>
    <button className="panel-primary-action" type="button" onClick={copy}>Copiar link</button>
    <button className="panel-secondary-action" type="button" onClick={share}>Compartilhar link</button>
    {status && <p role="status">{status}</p>}
  </div>;
}

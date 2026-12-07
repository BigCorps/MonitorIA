"use client";
import { useState } from "react";

export function PartnerLinkCopy({ url }: { url: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setStatus("Link copiado.");
    } catch {
      setStatus("Não foi possível copiar automaticamente. Selecione o endereço abaixo.");
    }
  }
  return <div>
    <label>Endereço de indicação<input type="url" readOnly value={url} onFocus={event => event.currentTarget.select()} /></label>
    <button type="button" onClick={copy}>Copiar link</button>
    <p role="status">{status}</p>
  </div>;
}

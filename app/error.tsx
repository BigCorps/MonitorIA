"use client";

import { useEffect } from "react";

function recoverableAssetError(error: Error) {
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|CSS_CHUNK_LOAD_FAILED/i.test(error.name + " " + error.message);
}

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    if (!recoverableAssetError(error) || !navigator.onLine) return;
    try {
      const key = "monitoria:asset-recovery:" + location.pathname;
      const previous = Number(sessionStorage.getItem(key) || "0");
      if (Date.now() - previous < 300_000) return;
      sessionStorage.setItem(key, String(Date.now()));
      location.reload();
    } catch {
      // Storage may be unavailable. Keep the manual recovery available.
    }
  }, [error]);

  return (
    <main role="alert" style={{ maxWidth: 520, margin: "12vh auto", padding: 24 }}>
      <h1>Não foi possível carregar a página</h1>
      <p>Ocorreu uma falha temporária de conexão ou carregamento. Tente novamente para continuar na MonitorIA.</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        <button type="button" className="panel-primary-action" onClick={() => window.location.reload()}>Recarregar página</button>
        <button type="button" className="panel-secondary-action" onClick={reset}>Tentar novamente</button>
        <a href="/dashboard" className="panel-secondary-action">Ir ao início</a>
      </div>
    </main>
  );
}

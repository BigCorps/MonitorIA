"use client";

import { useActionState } from "react";
import { issueMosaicSetupCode } from "./mosaic-actions";

export function MosaicInstallation() {
  const [state, action, pending] = useActionState(issueMosaicSetupCode, null);
  return (
    <section>
      <h2>Instalar e parear a MonitorIA VIP Mosaico</h2>
      <p>Use o instalador RC.1 assinado que você recebeu.</p>
      <form action={action}>
        <button type="submit" disabled={pending}>
          {pending ? "Gerando código…" : "Já instalei a MonitorIA VIP Mosaico"}
        </button>
      </form>
      {state && <p role="status">{state.message} {state.code && <code>{state.code}</code>}</p>}
      <ol>
        <li>Abra o software do DVR e deixe visíveis as câmeras que deseja testar. Mantenha a página do mosaico fixa.</li>
        <li>Abra a MonitorIA VIP Mosaico, cole o código e autorize a janela do DVR.</li>
        <li>Carregue as câmeras, associe até seis quadros e confirme o grupo no editor.</li>
      </ol>
      <p>A configuração dos quadros não inicia os 60 minutos.</p>
    </section>
  );
}

"use client";

import Link from "next/link";
import { useState } from "react";

export function CandidateCameraOffer({ cameras }: {
  cameras: { id: string; name: string; plan: string; included: boolean; active: boolean }[];
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const selectedCount = cameras.filter((camera) => !camera.active && selected.includes(camera.id)).length;
  return <>
    <h2>Prévia de Avisos por câmera</h2>
    <p>Seleção simulada, sem ativação ou cobrança. Avisos adicionais são individuais por câmera; créditos de WhatsApp e SMS são separados.</p>
    <fieldset>
      <legend>Selecione as câmeras adicionais</legend>
      {cameras.map((camera) => <div key={camera.id}>
        {camera.active
          ? <p>{camera.name} · {camera.plan} · {camera.included ? "Incluído no plano simulado" : "Adicional simulado"}</p>
          : <label><input type="checkbox" checked={selected.includes(camera.id)} onChange={(event) => {
            const checked = event.currentTarget.checked;
            setSelected((before) => checked ? [...before, camera.id] : before.filter((id) => id !== camera.id));
          }} /> {camera.name} · {camera.plan} · Disponível</label>}
      </div>)}
    </fieldset>
    <p aria-live="polite">{selectedCount} câmera(s) selecionada(s) · valores sob consulta.</p>
    <Link href="/contato" className="panel-secondary-action">Falar sobre contratação</Link>
  </>;
}

"use client";

import Link from "next/link";
import { useState } from "react";
import { formatBrl } from "@/src/billing/pricing";

export function CandidateCameraOffer({ cameras, monthlyPerCameraCents }: {
  cameras: { id: string; name: string; plan: string; included: boolean; active: boolean }[];
  monthlyPerCameraCents: number;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const selectedCount = cameras.filter((camera) => !camera.active && selected.includes(camera.id)).length;
  return <>
    <h2>Avisos por câmera</h2>
    <p>{formatBrl(monthlyPerCameraCents)} por câmera adicional ao mês. Créditos de WhatsApp e SMS são separados.</p>
    <fieldset>
      <legend>Selecione as câmeras adicionais</legend>
      {cameras.map((camera) => <div key={camera.id}>
        {camera.active
          ? <p>{camera.name} · {camera.plan} · {camera.included ? "Incluído no plano" : "Adicional ativo"}</p>
          : <label><input type="checkbox" checked={selected.includes(camera.id)} onChange={(event) => {
            const checked = event.currentTarget.checked;
            setSelected((before) => checked ? [...before, camera.id] : before.filter((id) => id !== camera.id));
          }} /> {camera.name} · {camera.plan} · Disponível</label>}
      </div>)}
    </fieldset>
    <p aria-live="polite">{selectedCount} câmera(s) · {formatBrl(monthlyPerCameraCents * selectedCount)} por mês na simulação.</p>
    <Link href="/contato" className="panel-secondary-action">Falar sobre contratação</Link>
  </>;
}

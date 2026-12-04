"use client";

import { useState } from "react";
import { mosaicCropBounds } from "@/agent/src/vip-mosaic/layout";
import type { MosaicDraft, MosaicDraftTile } from "@/src/lib/vip-mosaic-onboarding-contract";
import styles from "./mosaic-onboarding.module.css";

export function setupImageUrl(installation: string, previewId: string) {
  return `/api/vip/mosaic/setup?installation=${installation}&image=1&preview=${previewId}`;
}

function Crop({ image, draft, tile, decorative = false }: { image: string; draft: MosaicDraft; tile: MosaicDraftTile; decorative?: boolean }) {
  const bounds = mosaicCropBounds(tile.rect, draft.width, draft.height);
  const left = bounds.x / draft.width, top = bounds.y / draft.height;
  const w = bounds.width / draft.width, h = bounds.height / draft.height;
  return <div className={styles.crop} style={{ aspectRatio: (w * draft.width) / (h * draft.height) }}>
    <img src={image} alt={decorative ? "" : `Imagem de ${tile.name || "uma câmera selecionada"}`}
      style={{ width: `${100 / w}%`, left: `${-left * 100 / w}%`, top: `${-top * 100 / h}%` }} />
  </div>;
}

export function MosaicCameraNames({ draft, image, disabled, onSave }: {
  draft: MosaicDraft; image: string | null; disabled: boolean;
  onSave(tiles: { id: string; name: string; context: string }[]): void;
}) {
  const [tiles, setTiles] = useState(draft.tiles);
  const [active, setActive] = useState(0);
  const tile = tiles[active]!;
  const number = (index: number) => String(index + 1).padStart(2, "0");
  function edit(field: "name" | "context", value: string) {
    setTiles((previous) => previous.map((item, index) => index === active ? { ...item, [field]: value } : item));
  }
  const missing = tiles.filter((entry) => !entry.name.trim()).length;

  return <>
    <div className={styles.namingActions}>
      <span>{tiles.length} {tiles.length === 1 ? "câmera selecionada" : "câmeras selecionadas"}</span>
      {missing > 0 && <button className={styles.secondary} type="button" disabled={disabled}
        onClick={() => setTiles((previous) => previous.map((entry, index) =>
          entry.name.trim() ? entry : { ...entry, name: `Câmera ${number(index)}` }))}>Preencher nomes em sequência</button>}
    </div>
    <div className={styles.cameraGallery} aria-label="Câmeras selecionadas">
      {tiles.map((entry, index) => <button className={styles.cameraChoice} type="button" key={entry.id}
        aria-pressed={index === active} onClick={() => setActive(index)}>
        {image && <Crop image={image} draft={draft} tile={entry} decorative />}
        <span>{entry.name.trim() || `Quadro ${number(index)}`}</span>
      </button>)}
    </div>
    <div className={styles.cameraDetails}>
      <div>
        {image && <Crop image={image} draft={draft} tile={tile} />}
        {!image && <p>A imagem original expirou. Você pode manter os nomes ou voltar para conferir os quadros.</p>}
      </div>
      <div>
        <label htmlFor="mosaic-camera-name">Nome da câmera {number(active)}</label>
        <input id="mosaic-camera-name" value={tile.name} maxLength={100} placeholder="Ex.: Entrada principal"
          onChange={(event) => edit("name", event.target.value)} />
        <details>
          <summary>Adicionar contexto</summary>
          <label htmlFor="mosaic-camera-context">O que acontece neste local?</label>
          <input id="mosaic-camera-context" value={tile.context} maxLength={240} placeholder="Ex.: Entrada de clientes"
            onChange={(event) => edit("context", event.target.value)} />
        </details>
      </div>
    </div>
    <button className={styles.primary} type="button" disabled={disabled || !!missing}
      onClick={() => onSave(tiles.map(({ id, name, context }) => ({ id, name: name.trim(), context: context.trim() })))}>
      Confirmar nomes e continuar
    </button>
  </>;
}

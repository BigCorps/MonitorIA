"use client";

import { useEffect, useState } from "react";
import { gridRects, pixelRect, type MosaicRect } from "@/agent/src/vip-mosaic/layout";
import { minimumTileHeight, minimumTileWidth, suggestMosaicTiles } from "@/agent/src/vip-mosaic/tile-detection";
import type { MosaicDraft, MosaicDraftTile } from "@/src/lib/vip-mosaic-onboarding-contract";
import styles from "./mosaic-onboarding.module.css";

export function setupImageUrl(installation: string, previewId: string) {
  return `/api/vip/mosaic/setup?installation=${installation}&image=1&preview=${previewId}`;
}

const layouts = ["1x1", "1x2", "2x2", "2x3", "3x3", "3x4", "4x4", "4x6", "5x5", "4x8", "6x8", "8x8"];
const rectStyle = ({ top, left, right, bottom }: MosaicRect) => ({
  top: `${top * 100}%`, left: `${left * 100}%`, width: `${(right - left) * 100}%`, height: `${(bottom - top) * 100}%`,
});
type Area = { id: string; rect: MosaicRect };

function layoutRects(value: string) {
  const [rows, columns] = value.split("x").map(Number) as [number, number];
  if (rows * columns <= 25) return gridRects(rows, columns);
  return Array.from({ length: rows * columns }, (_, i) => ({
    left: (i % columns) / columns, right: (i % columns + 1) / columns,
    top: Math.floor(i / columns) / rows, bottom: (Math.floor(i / columns) + 1) / rows,
  }));
}

function detect(image: HTMLImageElement) {
  const canvas = document.createElement("canvas");
  const width = canvas.width = image.naturalWidth;
  const height = canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];
  ctx.drawImage(image, 0, 0);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const luma = new Uint8Array(width * height);
  for (let i = 0; i < luma.length; i++) {
    const at = i * 4;
    luma[i] = (rgba[at]! * 77 + rgba[at + 1]! * 150 + rgba[at + 2]! * 29) >> 8;
  }
  return suggestMosaicTiles({ width, height, luma });
}

function tilesFrom(rects: MosaicRect[], saved: readonly Area[] = []) {
  return rects.map((rect) => ({ id: saved.find((area) =>
    area.rect.top === rect.top && area.rect.left === rect.left &&
    area.rect.bottom === rect.bottom && area.rect.right === rect.right)?.id ?? crypto.randomUUID(), rect }));
}

export function MosaicTileSelection({ image, limit, draft, disabled, onSave }: {
  image: string; limit: number; draft: MosaicDraft | null; disabled: boolean;
  onSave(tiles: Area[]): void;
}) {
  const [areas, setAreas] = useState<Area[]>(draft?.tiles ?? []);
  const [selected, setSelected] = useState<Set<string>>(new Set(draft?.tiles.map(({ id }) => id)));
  const [layout, setLayout] = useState(draft ? "saved" : "");
  const [suggested, setSuggested] = useState<Area[]>([]);
  const [ready, setReady] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!unavailable) return;
    const timer = window.setTimeout(() => setAttempt((value) => value + 1), 4_000);
    return () => window.clearTimeout(timer);
  }, [unavailable, attempt]);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [changed, setChanged] = useState(false);

  function load(image: HTMLImageElement) {
    setReady(true);
    setUnavailable(false);
    setSize({ width: image.naturalWidth, height: image.naturalHeight });
    let result: Area[] = [];
    try { result = tilesFrom(detect(image), draft?.tiles); } catch { /* Preset selection stays available. */ }
    setSuggested(result);
    if (!changed && !draft && result.length) setAreas(result);
  }

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else if (next.size < limit) next.add(id);
      return next;
    });
  }

  const valid = (rect: MosaicRect) => {
    const bounds = pixelRect(rect, size.width, size.height);
    return bounds.width >= minimumTileWidth && bounds.height >= minimumTileHeight;
  };
  const validTiles = areas.filter(({ rect }) => valid(rect));
  const picked = validTiles.filter(({ id }) => selected.has(id));

  return <>
    <div className={styles.selectionToolbar}>
      <p>{ready ? <><strong>Imagem recebida</strong><span> · {picked.length} de {limit} selecionadas</span></> : "Carregando a imagem das câmeras…"}</p>
      <label>Divisão da tela
        <select value={layout} disabled={!ready || disabled} onChange={(event) => {
          const value = event.target.value;
          setChanged(true);
          setLayout(value);
          const next = value === "saved" ? draft?.tiles ?? [] : value
            ? tilesFrom(layoutRects(value), draft?.tiles) : suggested;
          setAreas(next);
          setSelected((current) => new Set(next.filter(({ id }) => current.has(id)).map(({ id }) => id)));
        }}>
          {draft && <option value="saved">Seleção salva</option>}
          <option value="">{suggested.length ? "Sugestão da MonitorIA" : "Escolha a divisão"}</option>
          {layouts.map((item) => <option key={item} value={item}>{item.replace("x", " × ")}</option>)}
        </select>
      </label>
    </div>
    <div className={styles.mosaicImage} aria-busy={!ready && !unavailable}
      style={ready ? { width: `min(100%, ${60 * size.width / size.height}vh)` } : undefined}>
      {unavailable && <p role="status">A imagem anterior ficou indisponível. Solicite uma nova prévia.</p>}
      {image && <img key={attempt} src={image} alt="Imagem da janela das câmeras" onLoad={(e) => load(e.currentTarget)}
        onError={() => { setReady(false); setUnavailable(true); }} />}
      {ready && areas.map(({ id, rect }, index) => {
        const chosen = selected.has(id);
        return <button key={id} type="button" className={styles.tile} style={rectStyle(rect)} aria-pressed={chosen}
          aria-label={`Quadro ${index + 1}`} disabled={disabled || !valid(rect) || (!chosen && picked.length >= limit)}
          onClick={() => toggle(id)}><span>{chosen ? "✓" : index + 1}</span></button>;
      })}
    </div>
    {ready && areas.length > validTiles.length && <p role="status">Alguns quadros estão pequenos demais para essa imagem. Confira a divisão escolhida.</p>}
    <button className={styles.primary} type="button" disabled={disabled || !ready || !picked.length}
      onClick={() => onSave(picked)}>{picked.length ? `Continuar com ${picked.length} ${picked.length === 1 ? "câmera" : "câmeras"}` : "Continuar"}</button>
  </>;
}

function Crop({ image, draft, tile, decorative = false }: { image: string; draft: MosaicDraft; tile: MosaicDraftTile; decorative?: boolean }) {
  const { left, right, top, bottom } = tile.rect;
  const w = right - left;
  const h = bottom - top;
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

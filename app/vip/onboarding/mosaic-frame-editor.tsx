"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { minimumTileHeight, minimumTileWidth, mosaicCropBounds, rectsOverlap, suggestMosaicTiles, type MosaicRect } from "@/agent/src/vip-mosaic/layout";
import type { MosaicDraft } from "@/src/lib/vip-mosaic-onboarding-contract";
import styles from "./mosaic-onboarding.module.css";

export type MosaicArea = { id: string; rect: MosaicRect };
type Selection = { areas: MosaicArea[]; selected: Set<string> };
type Raster = { width: number; height: number };
type Point = { x: number; y: number };
const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
const labels = {
  nw: "Canto superior esquerdo", n: "Borda superior", ne: "Canto superior direito", e: "Borda direita",
  se: "Canto inferior direito", s: "Borda inferior", sw: "Canto inferior esquerdo", w: "Borda esquerda",
};
type Operation = "draw" | "move" | typeof handles[number];
type Gesture = { pointer: number; mode: Operation; start: Point; area: MosaicArea; before: Selection; moved: boolean };
const layouts = ["1x1", "1x4", "2x2", "2x3", "3x3", "3x4", "4x4", "4x6", "4x8", "8x8"];
const clamp = (n: number, lower: number, upper: number) => Math.min(upper, Math.max(n, lower));
const snap = (n: number) => Math.round(n / 2) * 2;

function rectStyle({ top, left, right, bottom }: MosaicRect) {
  return { top: `${top * 100}%`, left: `${left * 100}%`, width: `${(right - left) * 100}%`, height: `${(bottom - top) * 100}%` };
}

function grid(value: string): MosaicRect[] {
  const [rows, columns] = value.split("x").map(Number) as [number, number];
  return Array.from({ length: rows * columns }, (_, index) => {
    const column = index % columns, row = Math.floor(index / columns);
    return { left: column / columns, right: (column + 1) / columns, top: row / rows, bottom: (row + 1) / rows };
  });
}

function normalize(left: number, top: number, right: number, bottom: number, size: Raster): MosaicRect {
  return { left: left / size.width, right: right / size.width, top: top / size.height, bottom: bottom / size.height };
}

function aligned(rect: MosaicRect, size: Raster) {
  const width = Math.floor(size.width / 2) * 2, height = Math.floor(size.height / 2) * 2;
  return normalize(clamp(snap(rect.left * size.width), 0, width), clamp(snap(rect.top * size.height), 0, height),
    clamp(snap(rect.right * size.width), 0, width), clamp(snap(rect.bottom * size.height), 0, height), size);
}

function detect(image: HTMLImageElement) {
  const canvas = document.createElement("canvas");
  const width = canvas.width = image.naturalWidth;
  const height = canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) return [];
  context.drawImage(image, 0, 0);
  const rgba = context.getImageData(0, 0, width, height).data;
  const luma = new Uint8Array(width * height);
  for (let index = 0; index < luma.length; index++) {
    const offset = index * 4;
    luma[index] = (rgba[offset]! * 77 + rgba[offset + 1]! * 150 + rgba[offset + 2]! * 29) >> 8;
  }
  return suggestMosaicTiles({ width, height, luma });
}

function adjust({ area, mode, start }: Gesture, point: Point, size: Raster) {
  const rightEdge = Math.floor(size.width / 2) * 2, bottomEdge = Math.floor(size.height / 2) * 2;
  const { x, y } = point;
  if (mode === "draw") return normalize(Math.min(x, start.x), Math.min(y, start.y), Math.max(x, start.x), Math.max(y, start.y), size);
  const bounds = mosaicCropBounds(area.rect, size.width, size.height);
  let left = bounds.x, top = bounds.y, right = left + bounds.width, bottom = top + bounds.height;
  const dx = x - start.x, dy = y - start.y;
  if (mode === "move") {
    const shiftX = clamp(dx, -left, rightEdge - right);
    const shiftY = clamp(dy, -top, bottomEdge - bottom);
    left += shiftX; right += shiftX; top += shiftY; bottom += shiftY;
  } else {
    if (mode.includes("w")) left = clamp(left + dx, 0, right - minimumTileWidth);
    if (mode.includes("e")) right = clamp(right + dx, left + minimumTileWidth, rightEdge);
    if (mode.includes("n")) top = clamp(top + dy, 0, bottom - minimumTileHeight);
    if (mode.includes("s")) bottom = clamp(bottom + dy, top + minimumTileHeight, bottomEdge);
  }
  return normalize(left, top, right, bottom, size);
}

function valid(rect: MosaicRect, size: Raster) {
  const bounds = mosaicCropBounds(rect, size.width, size.height);
  return bounds.width >= minimumTileWidth && bounds.height >= minimumTileHeight;
}

export function MosaicFrameEditor({ image, limit, draft, disabled, needsOriginReview, onImageAvailability, onSave }: {
  image: string; limit: number; draft: MosaicDraft | null; disabled: boolean; needsOriginReview?: boolean;
  onImageAvailability?(source: string, available: boolean): void;
  onSave(tiles: MosaicArea[], confirmedSource: boolean): void;
}) {
  const [config, setConfig] = useState<Selection>(() => ({ areas: draft?.tiles ?? [], selected: new Set(draft?.tiles.map(({ id }) => id)) }));
  const [activeId, setActive] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [raster, setRaster] = useState<Raster | null>(null);
  const [loaded, setLoaded] = useState("");
  const [failedImage, setFailedImage] = useState("");
  const unavailable = !!image && failedImage === image;
  const [attempt, setAttempt] = useState(0);
  const [warning, setWarning] = useState("");
  const [proposal, setProposal] = useState<MosaicRect[] | null>(null);
  const [aspectChanged, setAspectChanged] = useState(false);
  const [confirmedImage, setConfirmedImage] = useState("");
  const [history, setHistory] = useState<Selection[]>([]);
  const [dragRect, setDragRect] = useState<MosaicArea | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const drag = useRef<Gesture | null>(null);
  const initialDetection = useRef(false);

  useEffect(() => {
    if (!unavailable) return;
    const timer = window.setTimeout(() => setAttempt((previous) => previous + 1), 4_000);
    return () => window.clearTimeout(timer);
  }, [unavailable, attempt]);

  const ready = !!image && loaded === image && !unavailable && !!raster;
  const confirmed = !!image && confirmedImage === image;
  const editing = ready && !disabled && !aspectChanged && (!needsOriginReview || confirmed);
  const active = config.areas.find(({ id }) => id === activeId);
  const picked = config.areas.filter(({ id }) => config.selected.has(id));
  const geometryOk = !!raster && picked.every(({ rect }) => valid(rect, raster));
  const remember = (previous: Selection) => setHistory((items) => [...items.slice(-29), previous]);

  function choose(id: string) {
    setActive(id);
    if (config.selected.has(id) || config.selected.size >= limit) return;
    remember(config);
    setConfig({ ...config, selected: new Set([...config.selected, id]) });
  }

  function replace(rects: MosaicRect[], nextRaster: Raster) {
    const areas = rects.map((rect) => aligned(rect, nextRaster)).filter((rect) => valid(rect, nextRaster))
      .map((rect) => ({ id: config.areas.find((current) => Object.keys(rect).every((key) =>
        rect[key as keyof MosaicRect] === current.rect[key as keyof MosaicRect]))?.id ?? crypto.randomUUID(), rect }));
    remember(config);
    setConfig({ areas, selected: new Set(areas.filter(({ id }) => config.selected.has(id)).map(({ id }) => id)) });
    setActive(null);
    setProposal(null);
    setWarning(areas.length ? "" : "A imagem não indicou uma divisão. Arraste sobre a imagem para desenhar os quadros.");
  }

  function suggest(rects: MosaicRect[]) {
    if (!raster) return;
    if (!rects.length) { setWarning("A imagem não indicou uma divisão. Arraste sobre a imagem para desenhar os quadros."); return; }
    if (config.areas.length) setProposal(rects);
    else replace(rects, raster);
  }

  function load(next: HTMLImageElement) {
    const nextRaster = { width: next.naturalWidth, height: next.naturalHeight };
    const old = raster ?? draft;
    if (old && old.width * nextRaster.height !== old.height * nextRaster.width && config.areas.length) {
      setAspectChanged(true);
    }
    setLoaded(image);
    setFailedImage("");
    setRaster(nextRaster);
    onImageAvailability?.(image, true);
    if (!initialDetection.current) {
      initialDetection.current = true;
      if (!config.areas.length) {
        try {
          const rects = detect(next);
          if (rects.length) replace(rects, nextRaster);
        } catch { /* Drawing and presets remain available. */ }
      }
    }
  }

  function position(event: PointerEvent) {
    const bounds = picture.current?.getBoundingClientRect();
    if (!raster || !bounds?.width || !bounds.height) return null;
    return { x: clamp(snap((event.clientX - bounds.left) * raster.width / bounds.width), 0, Math.floor(raster.width / 2) * 2),
      y: clamp(snap((event.clientY - bounds.top) * raster.height / bounds.height), 0, Math.floor(raster.height / 2) * 2) };
  }

  function begin(event: PointerEvent, mode: Operation, area?: MosaicArea) {
    if (!editing || event.button !== 0 || drag.current || !stage.current || !raster) return;
    const start = position(event);
    if (!start) return;
    event.stopPropagation();
    if (area) setActive(area.id);
    setWarning("");
    const next = area ?? { id: crypto.randomUUID(), rect: normalize(start.x, start.y, start.x, start.y, raster) };
    drag.current = { pointer: event.pointerId, mode, start, area: next, before: config, moved: false };
    stage.current.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent) {
    const gesture = drag.current;
    const point = position(event);
    if (!gesture || gesture.pointer !== event.pointerId || !point || !raster) return;
    if (gesture.start.x !== point.x || gesture.start.y !== point.y) gesture.moved = true;
    if (gesture.moved) setDragRect({ ...gesture.area, rect: adjust(gesture, point, raster) });
  }

  function finish(event: PointerEvent, canceled = false) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    drag.current = null;
    setDragRect(null);
    const point = position(event);
    if (canceled || !point || !raster || !editing) return;
    if (!gesture.moved && point.x === gesture.start.x && point.y === gesture.start.y) {
      if (gesture.mode === "move") choose(gesture.area.id);
      return;
    }
    const rect = adjust(gesture, point, raster);
    if (!valid(rect, raster) || gesture.before.areas.some((area) => area.id !== gesture.area.id && rectsOverlap(area.rect, rect))) {
      setWarning("O quadro precisa ter espaço suficiente e ficar dentro da imagem, sem cobrir outro quadro.");
      return;
    }
    const patch = { id: gesture.area.id, rect };
    const selected = new Set(gesture.before.selected);
    if (selected.size < limit) selected.add(patch.id);
    remember(gesture.before);
    setConfig({ selected, areas: gesture.mode === "draw" ? [...gesture.before.areas, patch]
      : gesture.before.areas.map((area) => area.id === patch.id ? patch : area) });
    setActive(patch.id);
  }

  function remove(id: string, removeArea: boolean) {
    const selected = new Set(config.selected);
    selected.delete(id);
    remember(config);
    setConfig({ selected, areas: removeArea ? config.areas.filter((area) => area.id !== id) : config.areas });
    if (removeArea) setActive(null);
  }

  const display = dragRect && !config.areas.some(({ id }) => id === dragRect.id) ? [...config.areas, dragRect]
    : config.areas.map((area) => area.id === dragRect?.id ? dragRect : area);
  const focusArea = dragRect ?? active;
  const crop = focusArea && raster && valid(focusArea.rect, raster) ? mosaicCropBounds(focusArea.rect, raster.width, raster.height) : null;

  return <>
    {image && <><div className={styles.selectionToolbar}>
      <p role="status">{ready ? <><strong>Imagem recebida</strong><span> · {picked.length} de {limit} selecionadas</span></> :
        unavailable ? "A imagem anterior expirou ou ficou indisponível." : "Carregando a imagem das câmeras…"}</p>
      <div className={styles.editorTools}>
        <button className={styles.secondary} type="button" disabled={!editing}
          onClick={() => { try { if (picture.current) suggest(detect(picture.current)); } catch { setWarning("Não foi possível localizar os quadros."); } }}>Detectar quadros</button>
        <label>Divisão da tela <select defaultValue="" disabled={!editing} onChange={(event) => {
          if (event.target.value) suggest(grid(event.target.value));
          event.target.value = "";
        }}><option value="">Escolher</option>{layouts.map((item) => <option key={item} value={item}>{item.replace("x", " × ")}</option>)}</select></label>
        <label>Ampliação <select value={zoom} onChange={(event) => setZoom(Number(event.target.value))}>
          {[1, 1.25, 1.5, 2].map((factor) => <option value={factor} key={factor}>{factor * 100}%</option>)}
        </select></label>
        <button type="button" className={styles.secondary} disabled={!history.length || !editing} onClick={() => {
          const previous = history.at(-1);
          if (!previous) return;
          setHistory((items) => items.slice(0, -1)); setConfig(previous); setWarning("");
        }}>Desfazer</button>
      </div>
    </div>
    {proposal && <div className={styles.notice}>
      <p>Substituir os quadros atuais pela nova divisão?</p>
      <button className={styles.secondary} type="button" onClick={() => raster && replace(proposal, raster)}>Substituir quadros</button>{" "}
      <button className={styles.secondary} type="button" onClick={() => setProposal(null)}>Cancelar</button>
    </div>}
    {ready && (aspectChanged || needsOriginReview && !confirmed) && <div className={styles.notice} role="alert">
      <p>{aspectChanged ? "A proporção da imagem mudou. Confira cada quadro antes de continuar." : "A origem da imagem mudou. Confira cada quadro antes de continuar."}</p>
      <button className={styles.secondary} type="button" onClick={() => {
        setAspectChanged(false); setConfirmedImage(image); setConfig((current) => ({ ...current, selected: new Set() }));
      }}>Conferir os quadros na nova imagem</button>
    </div>}
    <div className={styles.editorViewport}>
      <div ref={stage} className={styles.editorStage} aria-label="Editor do mosaico"
        style={{ width: `${zoom * 100}%` }}
        onPointerDown={(event) => begin(event, "draw")} onPointerMove={move} onPointerUp={(event) => finish(event)}
        onPointerCancel={(event) => finish(event, true)} onLostPointerCapture={(event) => finish(event, true)}>
        <img key={`${image}:${attempt}`} ref={picture} src={image} alt="Imagem da janela das câmeras" draggable={false}
          style={{ visibility: unavailable ? "hidden" : undefined }}
          onLoad={(event) => load(event.currentTarget)} onError={() => {
            setFailedImage(image);
            onImageAvailability?.(image, false);
          }} />
        {ready && display.map((area, index) => {
          const focused = area.id === activeId;
          return <div key={area.id} className={styles.editorBox} data-focused={focused}
            data-drawing={dragRect?.id === area.id} style={rectStyle(area.rect)}>
            <button type="button" className={styles.editorTile} aria-pressed={config.selected.has(area.id)}
              aria-label={`Quadro ${index + 1}`} disabled={!editing}
              onPointerDown={(event) => begin(event, "move", area)}
              onClick={(event) => { if (event.detail === 0 && editing) choose(area.id); }}>
              <span>{config.selected.has(area.id) ? "✓" : index + 1}</span>
            </button>
            {focused && editing && handles.map((handle) =>
              <span key={handle} className={styles.handle} data-handle={handle} role="presentation" title={labels[handle]}
                onPointerDown={(event) => begin(event, handle, config.areas.find(({ id }) => id === area.id)!)} />)}
          </div>;
        })}
      </div>
    </div></>}
    {warning && <p className={styles.notice} role="alert">{warning}</p>}
    {ready && active && <div className={styles.frameDetails}>
      {crop && raster && <div className={styles.crop} style={{ aspectRatio: crop.width / crop.height }}>
        <img src={image} alt="Prévia do recorte selecionado" draggable={false} style={{ width: raster.width * 100 / crop.width + "%",
          left: -crop.x * 100 / crop.width + "%", top: -crop.y * 100 / crop.height + "%" }} />
      </div>}
      <div><p>{active && "name" in active && typeof active.name === "string" && active.name ? active.name : "Quadro selecionado"}</p>
        {crop && (crop.width < 160 || crop.height < 90) && <p className={styles.notice}>
          Nesta prévia, o recorte tem {crop.width} × {crop.height} pixels. Detalhes pequenos podem ficar difíceis de reconhecer.
        </p>}
        <button className={styles.secondary} type="button" disabled={!editing || !config.selected.has(active.id)}
          onClick={() => remove(active.id, false)}>Ignorar quadro</button>{" "}
        <button className={styles.secondary} type="button" disabled={!editing}
          onClick={() => remove(active.id, true)}>Excluir quadro</button>
      </div>
    </div>}
    <button className={styles.primary} type="button" disabled={!editing || !geometryOk || !picked.length || picked.length > limit}
      onClick={() => onSave(picked.map(({ id, rect }) => ({ id, rect })), confirmed)}>{picked.length ? `Continuar com ${picked.length} ${picked.length === 1 ? "câmera" : "câmeras"}` : "Continuar"}</button>
  </>;
}

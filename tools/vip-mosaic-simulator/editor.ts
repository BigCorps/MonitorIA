import { mountGroupEditor } from "./group-editor.js";
import { gridRects, MAX_TILES_PER_WINDOW, mosaicPresets, pixelRect, type MosaicPreset, type MosaicRect } from "../../agent/src/vip-mosaic/layout.js";
import { isDarkMosaicTile, minimumTileHeight, minimumTileWidth, suggestMosaicTiles } from "../../agent/src/vip-mosaic/tile-detection.js";

type Draft = { id: string; name: string; originalName: string | null; rect: MosaicRect };
type Point = { x: number; y: number };
type Editing = "draw" | "move" | "resize";
const svgNamespace = "http://www.w3.org/2000/svg";
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (part) => part.toString(16).padStart(2, "0")).join("");
const clamp = (v: number, low = 0, high = 1) => Math.max(low, Math.min(v, high));
const label = (index: number) => `Câmera ${String(index + 1).padStart(2, "0")}`;

export function mountMosaicEditor(simulator?: HTMLCanvasElement) {
  const advance = (step: number) => {
    if (document.body.hasAttribute("data-vip-desktop")) document.body.dataset.desktopStep = String(step);
  };
  const get = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!;
  const localOrigin = location.protocol === "http:" && location.hostname === "127.0.0.1";
  const fragment = new URLSearchParams(location.hash.slice(1));
  const candidate = localOrigin ? fragment.get("sessao") : null;
  const key = candidate && /^[A-Za-z0-9_-]{43}$/.test(candidate) ? candidate : null;
  if (key) history.replaceState(null, "", location.pathname + location.search);
  if (key && fragment.get("parear") === "1") {
    const pairing = get("installation-pairing");
    const form = get<HTMLFormElement>("installation-pairing-form");
    const input = form.querySelector("input")!;
    const button = form.querySelector("button")!;
    const message = get("installation-pairing-status");
    pairing.hidden = false;
    const needsPairing = document.body.hasAttribute("data-vip-desktop");
    const setup = get("editor");
    function showEditor() {
      form.hidden = true;
      setup.hidden = false;
      advance(1);
      message.textContent = "Instalação pareada. Autorize a janela do DVR para configurar o mosaico.";
      if (needsPairing) pairing.hidden = true;
    }
    if (needsPairing) {
      setup.hidden = true;
      form.hidden = true;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "Verificar disponibilidade";
      retry.hidden = true;
      message.after(retry);
      async function verifyPairing() {
        retry.disabled = true;
        message.textContent = "Verificando a instalação…";
        try {
          const response = await fetch("/pairing-status", {
            method: "POST", headers: { "X-MonitorIA-Editor-Key": key! },
            signal: AbortSignal.timeout(35_000),
          });
          if (!response.ok) throw new Error();
          const state = await response.json();
          if (state.configurationAvailable === true) { showEditor(); return; }
          if (state.paired === false) {
            form.hidden = false;
            message.textContent = "";
            retry.hidden = true;
            input.focus();
            return;
          }
          message.textContent = "Esta instalação já está pareada. O período de teste pode ter terminado ou a autorização está temporariamente indisponível. Confira o painel VIP e tente novamente.";
        } catch {
          message.textContent = "Não foi possível verificar a instalação. Confira a conexão e tente novamente.";
        } finally { retry.disabled = false; }
        retry.hidden = false;
      }
      retry.addEventListener("click", () => { void verifyPairing(); });
      void verifyPairing();
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      const code = input.value.trim();
      input.value = "";
      button.disabled = true;
      message.textContent = "Pareando a instalação…";
      try {
        const response = await fetch("/pair-installation", {
          method: "POST", body: code, headers: { "Content-Type": "text/plain", "X-MonitorIA-Editor-Key": key },
          signal: AbortSignal.timeout(40000),
        });
        if (response.status === 204) {
          showEditor();
        } else if (response.status === 403) {
          message.textContent = "O código foi recusado. Confira o código ou solicite outro.";
        } else {
          message.textContent = "Não foi possível concluir o pareamento. Tente novamente.";
        }
      } catch {
        message.textContent = "Não foi possível concluir o pareamento. Tente novamente.";
      } finally {
        button.disabled = false;
      }
    });
  }
  const editor = get("editor");
  const canvas = get<HTMLCanvasElement>("editor-image");
  const surface = document.querySelector<SVGSVGElement>("#editor-shapes")!;
  const cards = get("editor-cameras");
  const message = get("editor-status");
  const save = get<HTMLButtonElement>("editor-save");
  const preset = get<HTMLSelectElement>("editor-preset");
  const modeButtons = [...editor.querySelectorAll<HTMLButtonElement>("[data-edit]")];
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const fields = ["left", "top", "width", "height"].map((edge) => get<HTMLInputElement>(`editor-${edge}`));
  const coordinates = get<HTMLFieldSetElement>("editor-coordinates");
  let frame: { width: number; height: number; luma: Uint8Array } | undefined;
  let tiles: Draft[] = [];
  let selected: string | undefined;
  let mode: Editing = "move";
  let pendingImage = 0;
  let liveGeneration: string | null = null;
  let liveSequence: string | null = null;
  let ocrRunning = false;
  const lossMessages = new Map<string, MosaicRect>();
  let drag: { pointerId: number; id?: string; start: Point; base?: MosaicRect; next: MosaicRect } | undefined;

  const groupEditor = key && fragment.get("parear") === "1" ? mountGroupEditor(key, {
    map: () => frame && tiles.every((tile) => tile.name.trim() && geometryIsValid(tile.rect, tile.id))
      ? { width: frame.width, height: frame.height, tiles: tiles.map((tile) => ({ ...tile })) }
      : null,
    reference: () => liveGeneration && liveSequence
      ? { generation: Number(liveGeneration), sequence: Number(liveSequence) }
      : null,
    redraw: rebuild,
    apply: (layout) => {
      if (!frame || Math.abs((layout.width / layout.height) / (frame.width / frame.height) - 1) >= .01) return null;
      const restored = layout.tiles.map(({ rect, name, originalName }) => ({ id: uid(), rect, name, originalName }));
      if (restored.some((tile) => !geometryIsValid(tile.rect, tile.id, restored))) return null;
      tiles = restored;
      selected = tiles[0]?.id;
      return restored.map(({ id }) => id);
    },
    freeze: (frozen) => {
      const draft = get("editor-draft");
      if (draft.inert !== frozen) pendingImage++;
      draft.inert = frozen;
    },
  }) : null;

  function geometryIsValid(rect: MosaicRect, id?: string, others = tiles) {
    if (!frame) return false;
    if (![rect.left, rect.top, rect.right, rect.bottom].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) ||
      rect.left >= rect.right || rect.top >= rect.bottom) return false;
    const size = pixelRect(rect, frame.width, frame.height);
    return size.width >= minimumTileWidth && size.height >= minimumTileHeight && !others.some(({ id: otherId, rect: other }) =>
      otherId !== id && rect.left < other.right && rect.right > other.left && rect.top < other.bottom && rect.bottom > other.top);
  }

  function enableActions() {
    for (const item of editor.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("[data-requires-image]")) item.disabled = !frame;
    save.disabled = !tiles.length || tiles.some((tile) => !tile.name.trim() || !geometryIsValid(tile.rect, tile.id));
    groupEditor?.sync();
  }

  function element(name: "g" | "rect" | "text", attributes: Record<string, string | number>) {
    const node = document.createElementNS(svgNamespace, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    return node;
  }

  function overlay() {
    surface.replaceChildren();
    tiles.forEach(({ id, rect }, index) => {
      const active = id === selected;
      const area = id === drag?.id ? drag.next : rect;
      const group = element("g", { "data-tile": id, class: active ? "active-tile" : "" });
      group.append(element("rect", { x: area.left * 1000, y: area.top * 1000,
        width: (area.right - area.left) * 1000, height: (area.bottom - area.top) * 1000 }));
      const number = element("text", { x: area.left * 1000 + 7, y: area.top * 1000 + 25 });
      number.textContent = String(index + 1).padStart(2, "0");
      group.append(number);
      if (active) group.append(element("rect", { class: "size-handle", x: area.right * 1000 - 11, y: area.bottom * 1000 - 11, width: 11, height: 11 }));
      surface.append(group);
    });
    if (drag && !drag.id) {
      const area = drag.next;
      surface.append(element("rect", { class: "drawn-tile", x: area.left * 1000, y: area.top * 1000,
        width: (area.right - area.left) * 1000, height: (area.bottom - area.top) * 1000 }));
    }
  }

  function select(id?: string) {
    selected = id;
    const tile = tiles.find((item) => item.id === id);
    coordinates.disabled = !tile;
    for (const card of cards.children) card.classList.toggle("selected", card instanceof HTMLElement && card.dataset.camera === id);
    if (tile) {
      const { left, top, right, bottom } = tile.rect;
      [left, top, right - left, bottom - top].forEach((n, index) => fields[index]!.value = String(Math.round(n * 100000) / 1000));
    }
    overlay();
  }

  function rebuild() {
    cards.replaceChildren();
    if (!frame) { enableActions(); return; }
    tiles.forEach((tile, index) => {
      const crop = pixelRect(tile.rect, frame!.width, frame!.height);
      const card = document.createElement("li");
      card.dataset.camera = tile.id;
      const focus = document.createElement("button");
      focus.type = "button";
      focus.className = "preview";
      focus.setAttribute("aria-label", `Selecionar quadro ${index + 1}`);
      const image = document.createElement("canvas");
      image.width = 160;
      image.height = Math.max(1, Math.min(128, Math.round(160 * crop.height / crop.width)));
      image.getContext("2d")!.drawImage(canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, image.width, image.height);
      const badge = document.createElement("span");
      badge.textContent = String(index + 1).padStart(2, "0");
      focus.append(image, badge);
      focus.addEventListener("click", () => select(tile.id));
      const details = document.createElement("label");
      details.textContent = "Nome da câmera";
      const name = document.createElement("input");
      name.maxLength = 120;
      name.value = tile.name;
      name.addEventListener("focus", () => select(tile.id));
      name.addEventListener("input", () => { tile.name = name.value; enableActions(); });
      details.append(name);
      const dimensions = document.createElement("small");
      const availability = lossMessages.get(tile.id) === tile.rect ? " · Aviso de falta de sinal" :
        isDarkMosaicTile(frame!, tile.rect) ? " · Imagem escura" : "";
      dimensions.textContent = `${crop.width} × ${crop.height} · ${(crop.width / crop.height).toFixed(2).replace(".", ",")}:1${availability}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Excluir";
      remove.setAttribute("aria-label", `Excluir quadro ${index + 1}`);
      remove.addEventListener("click", () => {
        tiles = tiles.filter(({ id }) => id !== tile.id);
        if (selected === tile.id) selected = tiles[0]?.id;
        message.textContent = "Quadro excluído.";
        rebuild();
      });
      card.append(focus, details, dimensions, remove);
      groupEditor?.addCameraSelector(card, tile.id);
      cards.append(card);
    });
    select(selected);
    enableActions();
  }

  function replace(rects: MosaicRect[], automatic: boolean) {
    if (!rects.length) {
      message.textContent = "A separação entre os quadros ficou incerta. Desenhe os quadros ou escolha um layout.";
      return;
    }
    groupEditor?.clearLinks();
    const used = new Set<string>();
    tiles = rects.map((rect, index) => {
      // Keep a name only for the same region, never by slot after a changed layout.
      const existing = tiles.find((tile) => !used.has(tile.id) &&
        (["left", "top", "right", "bottom"] as const).every((edge) => Math.abs(tile.rect[edge] - rect[edge]) < .005));
      if (existing) used.add(existing.id);
      return existing ? { ...existing, rect } : { id: uid(), name: label(index), originalName: null, rect };
    });
    selected = tiles[0]?.id;
    message.textContent = automatic
      ? `Identificamos ${tiles.length} quadros. Confira os recortes antes de confirmar.`
      : `${tiles.length} quadros. Confira os recortes antes de confirmar.`;
    rebuild();
  }

  function takeImage(image: CanvasImageSource, width: number, height: number) {
    if (width < 160 || height < 90 || width * height > 16_777_216 || width > 8192 || height > 8192) {
      message.textContent = "Use uma imagem entre 160 × 90 e 16 milhões de pixels.";
      return false;
    }
    liveGeneration = liveSequence = null;
    groupEditor?.invalidateCapture();
    const keep = frame && Math.abs((width / height) / (frame.width / frame.height) - 1) < .01;
    canvas.width = width;
    canvas.height = height;
    context.drawImage(image, 0, 0);
    const rgba = context.getImageData(0, 0, width, height).data;
    const luma = new Uint8Array(width * height);
    for (let i = 0; i < luma.length; i++) luma[i] = (77 * rgba[i * 4]! + 150 * rgba[i * 4 + 1]! + 29 * rgba[i * 4 + 2]!) >> 8;
    frame = { width, height, luma };
    lossMessages.clear();
    get("editor-surface").hidden = false;
    if (!keep) { groupEditor?.clearLinks(); tiles = []; selected = undefined; }
    rebuild();
    if (tiles.length) message.textContent = "Imagem atualizada. Confira se os quadros continuam nas mesmas posições.";
    else replace(suggestMosaicTiles(frame), true);
    return true;
  }

  if (key && fragment.get("captura") === "1") {
    const launch = get<HTMLButtonElement>("editor-start-capture");
    const preview = get<HTMLButtonElement>("editor-window-image");
    const requestCapture = (route: string) => fetch(route, {
      method: "POST", headers: { "X-MonitorIA-Editor-Key": key }, signal: AbortSignal.timeout(5000),
    });
    let checking = false;
    setInterval(async () => {
      if (!liveGeneration || checking) return;
      checking = true;
      const generation = liveGeneration;
      let consentLost = false;
      try {
        const response = await requestCapture("/capture-state");
        const activeGeneration = response.headers.get("X-MonitorIA-Capture-Generation");
        consentLost = (response.status === 200 || response.status === 204) && activeGeneration !== generation;
      } catch {
        // A failed local request cannot vouch for the capture generation.
      } finally {
        checking = false;
        if (consentLost && liveGeneration === generation) {
          liveGeneration = liveSequence = null;
          pendingImage++;
          canvas.width = canvas.height = 1;
          get("editor-surface").hidden = true;
          groupEditor?.invalidateCapture();
          message.textContent = "A prévia da janela terminou. Autorize a captura e carregue uma nova imagem.";
        }
      }
    }, 1500);
    launch.hidden = preview.hidden = false;
    launch.addEventListener("click", async () => {
      launch.disabled = true;
      try {
        if (!(await requestCapture("/start-capture")).ok) throw new Error();
        advance(2);
        message.textContent = "Selecione e autorize a janela no aplicativo de captura. Depois, use a imagem da janela aqui.";
      } catch {
        message.textContent = "Não foi possível abrir a captura de janela.";
      } finally { launch.disabled = false; }
    });
    preview.addEventListener("click", async () => {
      const pending = ++pendingImage;
      preview.disabled = true;
      try {
        const response = await requestCapture("/capture-preview");
        if (response.status === 204) {
          if (pending === pendingImage) message.textContent = "Aguardando imagem da janela autorizada.";
          return;
        }
        const generation = response.headers.get("X-MonitorIA-Capture-Generation");
        if (!response.ok || !generation) throw new Error();
        const image = await createImageBitmap(await response.blob());
        try {
          if (pending === pendingImage && takeImage(image, image.width, image.height)) {
            advance(3);
            liveGeneration = generation;
            liveSequence = response.headers.get("X-MonitorIA-Capture-Sequence");
            groupEditor?.sync();
          }
        } finally { image.close(); }
      } catch {
        if (pending === pendingImage) message.textContent = "A imagem da janela está indisponível. Confira a autorização de captura.";
      } finally { preview.disabled = false; }
    });
  }

  if (simulator) get("editor-use-simulator").addEventListener("click", () => {
    pendingImage++;
    takeImage(simulator, simulator.width, simulator.height);
  });
  get<HTMLInputElement>("editor-open-image")?.addEventListener("change", async (event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (file.size > 70 * 1024 * 1024 || !/\.(bmp|png|jpe?g)$/i.test(file.name)) {
      message.textContent = "Selecione um arquivo BMP, PNG ou JPEG de até 70 MB.";
      return;
    }
    const pending = ++pendingImage;
    try {
      const image = await createImageBitmap(file);
      try {
        if (pending === pendingImage) takeImage(image, image.width, image.height);
      } finally { image.close(); }
    } catch { if (pending === pendingImage) message.textContent = "Não foi possível abrir a imagem."; }
  });
  get("editor-detect").addEventListener("click", () => { if (frame) replace(suggestMosaicTiles(frame), true); });
  get("editor-apply").addEventListener("click", () => {
    const [rows, columns] = mosaicPresets[preset.value as MosaicPreset];
    replace(gridRects(rows, columns).slice(0, MAX_TILES_PER_WINDOW), false);
  });
  get("editor-ocr").addEventListener("click", async () => {
    if (!frame || !tiles.length || ocrRunning) return;
    const Detector = (window as Window & { TextDetector?: new () => {
      detect: (image: HTMLCanvasElement) => Promise<Array<{ rawValue: string }>>;
    } }).TextDetector;
    if (!Detector && !key) {
      message.textContent = "A leitura de texto não está disponível neste navegador. Você pode digitar os nomes.";
      return;
    }
    ocrRunning = true;
    const image = frame;
    const requestGeneration = pendingImage;
    const startingTiles = [...tiles];
    let found = 0;
    try {
      const engine = Detector ? new Detector() : undefined;
      const crop = document.createElement("canvas");
      const draw = crop.getContext("2d")!;
      for (const tile of startingTiles) {
        const position = pixelRect(tile.rect, image.width, image.height);
        const rect = tile.rect;
        crop.width = Math.min(position.width, 1024);
        crop.height = Math.max(1, Math.floor(position.height * .22 * crop.width / position.width));
        draw.drawImage(canvas, position.x, position.y, position.width, Math.max(1, Math.floor(position.height * .22)),
          0, 0, crop.width, crop.height);
        let lines: string[];
        if (engine) lines = (await engine.detect(crop)).map(({ rawValue }) => rawValue.trim());
        else {
          const image = await new Promise<Blob | null>((resolve) => crop.toBlob(resolve, "image/png"));
          if (!image) throw new Error("local_ocr_crop_unavailable");
          const response = await fetch("/local-ocr", { method: "POST", body: image,
            headers: { "X-MonitorIA-Editor-Key": key! }, signal: AbortSignal.timeout(6000) });
          if (!response.ok) throw new Error("local_ocr_unavailable");
          lines = await response.json() as string[];
        }
        const text = lines.find((line) => /[\p{L}]/u.test(line));
        if (frame !== image || pendingImage !== requestGeneration) return;
        const index = tiles.indexOf(tile);
        if (!text || index < 0 || tile.rect !== rect) continue;
        if (lines.some((line) => /(?:sem sinal|no signal|desconectad[ao]|offline)/i.test(line))) {
          lossMessages.set(tile.id, rect);
          found++;
          continue;
        }
        tile.originalName = text.slice(0, 120);
        if (tile.name === label(index)) tile.name = tile.originalName;
        found++;
      }
      message.textContent = found ? "Leitura concluída. Confira os nomes e avisos em cada quadro." : "Nenhum nome legível. Você pode digitar os nomes.";
      rebuild();
    } catch { message.textContent = "A leitura de texto está indisponível. Você pode digitar os nomes."; }
    finally { ocrRunning = false; }
  });
  modeButtons.forEach((button) => button.addEventListener("click", () => {
    mode = button.dataset.edit as Editing;
    modeButtons.forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
  }));

  // Same coordinate convention as the Standard camera-area editor. Use the
  // displayed image bounds so pointer gestures work at any zoom.
  function point(event: PointerEvent) {
    const bounds = surface.getBoundingClientRect();
    return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) };
  }
  surface.addEventListener("pointerdown", (event) => {
    if (!frame || drag || event.button !== 0) return;
    const start = point(event);
    const hit = tiles.find(({ rect }) => start.x >= rect.left && start.x <= rect.right && start.y >= rect.top && start.y <= rect.bottom);
    const tile = mode === "draw" ? undefined : hit;
    if (!tile && mode !== "draw") return;
    if (!tile && tiles.length >= MAX_TILES_PER_WINDOW) {
      message.textContent = "Uma janela pode ter até 24 quadros.";
      return;
    }
    if (tile) select(tile.id);
    drag = { pointerId: event.pointerId, id: tile?.id, base: tile?.rect, start,
      next: tile?.rect ?? { left: start.x, right: start.x, top: start.y, bottom: start.y } };
    surface.setPointerCapture(event.pointerId);
  });
  surface.addEventListener("pointermove", (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    const p = point(event);
    const { base, start } = drag;
    if (!base) drag.next = { left: Math.min(start.x, p.x), top: Math.min(start.y, p.y), right: Math.max(start.x, p.x), bottom: Math.max(start.y, p.y) };
    else if (mode === "resize") drag.next = { ...base,
      right: clamp(base.right + p.x - start.x, base.left + .001), bottom: clamp(base.bottom + p.y - start.y, base.top + .001) };
    else {
      const x = clamp(p.x - start.x, -base.left, 1 - base.right);
      const y = clamp(p.y - start.y, -base.top, 1 - base.bottom);
      drag.next = { left: base.left + x, top: base.top + y, right: base.right + x, bottom: base.bottom + y };
    }
    overlay();
  });
  function finish(event: PointerEvent, cancel: boolean) {
    if (drag?.pointerId !== event.pointerId) return;
    const { id, next } = drag;
    drag = undefined;
    if (cancel) { overlay(); return; }
    if (!geometryIsValid(next, id)) {
      message.textContent = "Confira o tamanho do quadro e evite sobrepor câmeras.";
      overlay();
      return;
    }
    const tile = tiles.find((item) => item.id === id);
    if (tile) {
      tile.rect = next;
      groupEditor?.clearLinks(tile.id);
    } else {
      selected = uid();
      tiles.push({ id: selected, rect: next, name: label(tiles.length), originalName: null });
    }
    message.textContent = "Quadro atualizado.";
    rebuild();
  }
  surface.addEventListener("pointerup", (event) => finish(event, false));
  surface.addEventListener("pointercancel", (event) => finish(event, true));
  surface.addEventListener("lostpointercapture", (event) => finish(event, true));

  get("editor-apply-coordinates").addEventListener("click", () => {
    const tile = tiles.find(({ id }) => id === selected);
    if (!tile) return;
    const [left, top, width, height] = fields.map((field) => field.valueAsNumber / 100);
    const next = { left: left!, top: top!, right: left! + width!, bottom: top! + height! };
    if (!geometryIsValid(next, tile.id)) { message.textContent = "Confira o tamanho do quadro e evite sobreposições."; return; }
    tile.rect = next;
    groupEditor?.clearLinks(tile.id);
    message.textContent = "Quadro atualizado.";
    rebuild();
  });

  save.addEventListener("click", () => {
    if (save.disabled || !frame) return;
    const file = new Blob([JSON.stringify({ version: 1, kind: "mosaic-layout-preview", width: frame.width, height: frame.height,
      tiles: tiles.map((tile) => ({ ...tile, name: tile.name.trim() })) }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(file);
    const link = Object.assign(document.createElement("a"), { href: url, download: "monitoria-vip-quadros.json" });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    message.textContent = "Mapa confirmado e salvo. O mapa será usado para conferir a posição dos quadros.";
  });

  get<HTMLInputElement>("editor-open-map").addEventListener("change", async (event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file || !frame) return;
    try {
      if (file.size > 32_000) throw new Error();
      const data = JSON.parse(await file.text());
      if (data?.kind !== "mosaic-layout-preview" || data.version !== 1 ||
          !Number.isFinite(data.width) || !Number.isFinite(data.height) || data.height <= 0 ||
          Math.abs((data.width / data.height) / (frame.width / frame.height) - 1) >= .01 ||
          !Array.isArray(data.tiles) || !data.tiles.length || data.tiles.length > MAX_TILES_PER_WINDOW) throw new Error();
      const candidates: Draft[] = data.tiles.map(({ id, name, originalName, rect }: Draft) => {
        if (typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id) || typeof name !== "string" ||
          !name.trim() || name.length > 120 || !(originalName === null || typeof originalName === "string" && originalName.length <= 120)) throw new Error();
        return { id, name, originalName, rect };
      });
      if (new Set(candidates.map(({ id }) => id)).size !== candidates.length ||
          candidates.some((tile) => !geometryIsValid(tile.rect, tile.id, candidates))) throw new Error();
      groupEditor?.clearLinks();
      tiles = candidates;
      selected = tiles[0]?.id;
      message.textContent = "Mapa aberto. Confira os quadros na imagem atual.";
      rebuild();
    } catch { message.textContent = "O mapa é inválido ou tem uma proporção diferente da imagem atual."; }
  });
  rebuild();
}

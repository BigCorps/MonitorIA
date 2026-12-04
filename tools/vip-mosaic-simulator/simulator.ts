import { mountMosaicEditor } from "./editor.js";
import { gridRects, MAX_TILES_PER_WINDOW, mosaicPresets, pixelRect, type MosaicPreset } from "../../agent/src/vip-mosaic/layout.js";

const layout = document.querySelector<HTMLSelectElement>("#layout")!;
const resolution = document.querySelector<HTMLSelectElement>("#resolution")!;
const scenario = document.querySelector<HTMLSelectElement>("#scenario")!;
const tile = document.querySelector<HTMLSelectElement>("#tile")!;
const canvas = document.querySelector<HTMLCanvasElement>("#mosaic")!;
const context = canvas.getContext("2d", { alpha: false })!;
const input = new URLSearchParams(location.search);
const validation = input.get("validation") === "1";
const rawGroup = Number(input.get("group") ?? 1);
const group = [1, 2, 3].includes(rawGroup) ? rawGroup : 1;
const preset = input.get("layout");
layout.value = preset && (preset === "main" || Object.hasOwn(mosaicPresets, preset)) ? preset : "4x6";
if ([...resolution.options].some((option) => option.value === input.get("resolution"))) resolution.value = input.get("resolution")!;
if ([...scenario.options].some((option) => option.value === input.get("scenario"))) scenario.value = input.get("scenario")!;
document.title = `MonitorIA VIP · Simulador · Grupo ${group}`;

let epoch = performance.now();
let regions = gridRects(1, 1);
let affected = 0;
let sourceOrder: number[] = [];

function configure() {
  if (layout.value === "main") {
    regions = [{ left: 0, right: 2 / 3, top: 0, bottom: 1 },
      ...gridRects(3, 1).map((rect) => ({ ...rect, left: 2 / 3 }))];
  } else {
    const [rows, columns] = mosaicPresets[layout.value as MosaicPreset];
    regions = gridRects(rows, columns).slice(0, layout.value === "5x5" ? 24 : MAX_TILES_PER_WINDOW);
  }
  canvas.height = Number(resolution.value);
  canvas.width = canvas.height * 16 / 9;
  canvas.dataset.visibleTiles = String(regions.length);
  canvas.dataset.group = String(group);
  tile.replaceChildren(...regions.map((_, index) => new Option(String(index + 1), String(index))));
  affected = 0;
  sourceOrder = regions.map((_, index) => index);
  epoch = performance.now();
}

function person(x: number, y: number, size: number, color: string) {
  context.fillStyle = color;
  context.beginPath();
  context.arc(x + size / 2, y, size / 3, 0, Math.PI * 2);
  context.fill();
  context.fillRect(x, y + size / 3, size, size);
}

function render(elapsed: number) {
  const scene = scenario.value;
  const phase = (elapsed % 8) / 8;
  context.fillStyle = "#000";
  context.fillRect(0, 0, canvas.width, canvas.height);
  regions.forEach((region, index) => {
    const { x, y, width, height } = pixelRect(region, canvas.width, canvas.height);
    const source = sourceOrder[index]!;
    const active = source === affected || (scene === "busy" && source % 2 === 0) ||
      (validation && scene === "barrier" && source % 4 === 0);
    if (active && scene === "black") return;

    context.save();
    context.beginPath();
    context.rect(x + 1, y + 1, width - 2, height - 2);
    context.clip();
    const hue = ((group - 1) * 24 + source) * 47 % 360;
    context.fillStyle = `hsl(${hue}, 18%, ${active && scene === "light" && phase >= 0.5 ? 65 : 38}%)`;
    context.fillRect(x, y, width, height);
    context.fillStyle = "#152025";
    context.fillRect(x + width * 0.12, y + height * 0.21, width * 0.22, height * 0.52);
    context.fillStyle = "#867a60";
    context.fillRect(x + width / 2, y + height * 0.65, width * 0.43, height * 0.14);

    if (active) {
      const size = height * 0.12;
      if (["entrance", "delivery", "queue", "busy", "frozen", "steady"].includes(scene)) {
        const position = scene === "frozen" || scene === "steady" ? 0.35 : phase;
        const staticScene = scene === "frozen" || scene === "steady";
        const direction = staticScene || Math.floor(elapsed / 8) % 2 === 0 ? position : 1 - position;
        const people = scene === "queue" || scene === "busy" ? 4 : 1;
        for (let i = 0; i < people; i++) person(x + (0.09 + direction * 0.45 + i * 0.1) * width, y + height * 0.43, size, "#e9d38c");
        if (scene === "delivery") {
          context.fillStyle = "#b68558";
          context.fillRect(x + (0.10 + direction * 0.45) * width, y + height * 0.54, size, size * 0.8);
        }
      }
      if (scene === "barrier") {
        context.fillStyle = "#d1b65f";
        context.fillRect(x + width * 0.12, y + height * 0.21, width * (phase < 0.5 ? 0.21 : 0.04), height * 0.52);
      }
      if (scene === "offline") {
        context.fillStyle = "#252525";
        context.fillRect(x, y, width, height);
        context.fillStyle = "#ddd";
        context.font = `${height * 0.10}px sans-serif`;
        context.fillText("SEM SINAL", x + width * 0.32, y + height * 0.52);
      }
    }
    context.font = `${Math.max(14, height * 0.075)}px monospace`;
    context.fillStyle = "#fff";
    const clock = active && scene === "frozen" ? 0 : Math.floor(elapsed);
    context.fillText(`G${group} C${String(source + 1).padStart(2, "0")} · ${clock}s`, x + 8, y + height * 0.14);
    context.restore();
  });

  if (scene === "menu") {
    context.fillStyle = "#18212b";
    context.fillRect(canvas.width * 0.26, canvas.height * 0.18, canvas.width * 0.48, canvas.height * 0.64);
    context.fillStyle = "#fff";
    context.font = `${canvas.height * 0.035}px system-ui`;
    context.fillText("Configurações do simulador", canvas.width * 0.31, canvas.height * 0.32);
  }
  canvas.dataset.scene = scene;
}

function paint(now: number) {
  render((now - epoch) / 1000);
  setTimeout(() => requestAnimationFrame(paint), 80);
}

function swapSources() {
  [sourceOrder[0], sourceOrder[1]] = [sourceOrder[1]!, sourceOrder[0]!];
}

layout.addEventListener("change", configure);
resolution.addEventListener("change", configure);
scenario.addEventListener("change", () => { epoch = performance.now(); });
tile.addEventListener("change", () => { affected = Number(tile.value); });
document.querySelector("#restart")!.addEventListener("click", () => { epoch = performance.now(); });
document.querySelector("#fullscreen")!.addEventListener("click", async () => {
  try { await canvas.requestFullscreen(); }
  catch { window.alert("Este navegador não permitiu abrir o mosaico em tela cheia."); }
});
document.querySelector("#swap")!.addEventListener("click", swapSources);
configure();
if (validation) {
  // Both source identity and pixels come from the same synchronous draw.
  // This hook belongs only to the loopback simulator.
  Object.defineProperty(window, "takeMosaicValidationFrame", {
    value: (elapsed: number) => {
      if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > 120) throw new Error("invalid_fixture_time");
      render(elapsed);
      return {
        windowId: `simulator-window-${group}`,
        groupId: `simulator-group-${group}`,
        revision: `simulator-${layout.value}-${resolution.value}`,
        width: canvas.width, height: canvas.height, content: scenario.value === "menu" ? "menu" : "mosaic",
        assignments: regions.map((rect, index) => ({
          cameraId: `g${group}-c${index + 1}`, sourceId: `g${group}-s${sourceOrder[index]! + 1}`, rect,
        })),
        jpeg: canvas.toDataURL("image/jpeg", 0.85).split(",")[1],
      };
    },
  });
} else {
  mountMosaicEditor(canvas);
  if (!document.body.hasAttribute("data-vip-desktop")) requestAnimationFrame(paint);
}

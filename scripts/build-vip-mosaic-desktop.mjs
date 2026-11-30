import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

const [output, backend] = process.argv.slice(2);
if (!output || !backend) throw new Error("usage: build-vip-mosaic-desktop.mjs OUTPUT BACKEND_ORIGIN");
const endpoint = new URL(backend);
if (endpoint.protocol !== "https:" || endpoint.href !== endpoint.origin + "/" ||
    endpoint.origin !== "https://vip.monitoria.cam") {
  throw new Error("vip_backend_origin_not_approved");
}
const runtime = path.resolve(output, "runtime");
await mkdir(runtime, { recursive: true });
const source = "tools/vip-mosaic-simulator";
const simulator = await readFile(source + "/index.html", "utf8");
const template = await readFile(source + "/desktop.html", "utf8");
const controls = simulator.slice(simulator.indexOf('  <section id="installation-pairing"'), simulator.indexOf("</body>"))
  .split("\n").filter((line) => !line.includes('class="simulator-only"')).join("\n")
  .replace('id="editor" aria-labelledby="editor-title"', 'id="editor" aria-labelledby="editor-title" hidden')
  .replace('Código de pareamento <input type="password"', 'Código de pareamento <input type="password" aria-label="Código de pareamento"')
  .replace('<label>Abrir mapa salvo<input type="file" id="editor-open-map" accept=".json" data-requires-image></label>',
    '<label class="desktop-file"><input type="file" id="editor-open-map" accept=".json" data-requires-image><span>Escolher mapa salvo</span></label>')
  .replace(/(<fieldset id="editor-coordinates"[\s\S]*?<button id="editor-save"[^>]*>.*?<\/button>)/, '<details id="editor-advanced"><summary>Ajustes avançados e exportação</summary>$1</details>')
  .replace("Use o simulador ou abra uma imagem salva pela prévia de captura.", "Selecione a janela do DVR para carregar a prévia.");
if (!controls.startsWith('  <section id="installation-pairing"')) throw new Error("Desktop editor controls missing");
await Promise.all([
  build({ entryPoints: [source + "/server.mjs"], outfile: path.join(runtime, "server.mjs"),
    bundle: true, platform: "node", format: "esm", external: ["sharp", "esbuild"] }),
  build({ entryPoints: ["agent/src/vip-mosaic/windows-onboarding.ts"], outfile: path.join(runtime, "desktop.mjs"),
    bundle: true, platform: "node", format: "esm", external: ["sharp"] }),
  build({ entryPoints: [source + "/desktop.ts"], outfile: path.join(runtime, "desktop.js"),
    bundle: true, platform: "browser" }),
  cp("installer/monitoria.ico", path.join(runtime, "monitoria.ico")),
  writeFile(path.join(runtime, "index.html"), template.replace("<!-- VIP_EDITOR_CONTROLS -->", () => controls)),
  cp(source + "/desktop.css", path.join(runtime, "desktop.css")),
  cp("public/vip-favicon.svg", path.join(runtime, "vip-favicon.svg")),
  cp("scripts/start-vip-mosaic-desktop.cjs", path.join(runtime, "start.cjs")),
  writeFile(path.join(runtime, "pilot.json"), JSON.stringify({ backend: endpoint.origin }) + "\n", { flag: "wx" }),
]);

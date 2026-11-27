import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const output = process.argv[2];
if (!output) throw new Error("Informe o diretório de saída.");
const simulator = new URL("../tools/vip-mosaic-simulator/", import.meta.url);
const [{ outputFiles }, template] = await Promise.all([
  build({
    entryPoints: [fileURLToPath(new URL("simulator.ts", simulator))],
    target: "chrome105", bundle: true, write: false, sourcemap: false, minifyWhitespace: true, legalComments: "none",
  }),
  readFile(new URL("index.html", simulator), "utf8"),
]);
const script = `\n${outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}\n`;
const hash = createHash("sha256").update(script).digest("base64");
const policy = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src blob: data:; base-uri 'none'; form-action 'none'`;
const html = template.replace('<script defer src="/simulator.js"></script>', () =>
  `<meta http-equiv="Content-Security-Policy" content="${policy}">\n<script type="module">${script}</script>`);
if (html === template) throw new Error("O modelo HTML do simulador está incompatível.");
await mkdir(output, { recursive: true });
await writeFile(path.join(output, "MonitorIA-VIP-Simulador.html"), html);

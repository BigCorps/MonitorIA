import { cp, mkdir, writeFile } from "node:fs/promises";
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
await Promise.all([
  build({ entryPoints: [source + "/server.mjs"], outfile: path.join(runtime, "server.mjs"),
    bundle: true, platform: "node", format: "esm", external: ["sharp", "esbuild"] }),
  build({ entryPoints: ["agent/src/vip-mosaic/windows-onboarding.ts"], outfile: path.join(runtime, "desktop.mjs"),
    bundle: true, platform: "node", format: "esm", external: ["sharp"] }),
  build({ entryPoints: [source + "/desktop.ts"], outfile: path.join(runtime, "desktop.js"),
    bundle: true, platform: "browser" }),
  cp("installer/monitoria.ico", path.join(runtime, "monitoria.ico")),
  cp(source + "/desktop.html", path.join(runtime, "index.html")),
  cp(source + "/desktop.css", path.join(runtime, "desktop.css")),
  cp("public/vip-favicon.svg", path.join(runtime, "vip-favicon.svg")),
  cp("scripts/start-vip-mosaic-desktop.cjs", path.join(runtime, "start.cjs")),
  writeFile(path.join(runtime, "pilot.json"), JSON.stringify({ backend: endpoint.origin }) + "\n", { flag: "wx" }),
]);

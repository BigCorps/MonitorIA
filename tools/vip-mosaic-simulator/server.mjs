import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { createLocalOcr } from "./local-ocr.mjs";

const ocrExecutable = process.env.MONITORIA_VIP_OCR_EXECUTABLE;
const systemVariables = new Set(["path", "systemroot", "windir", "comspec", "tmp", "temp", "tmpdir", "lang", "tessdata_prefix"]);
const localOcr = ocrExecutable && createLocalOcr({
  executable: ocrExecutable,
  language: process.env.MONITORIA_VIP_OCR_LANGUAGE,
  env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => systemVariables.has(name.toLowerCase()))),
    OMP_THREAD_LIMIT: "1" },
});

// The Windows launcher supplies the approved backend origin. The browser
// cannot choose a destination or access the installation private key.
const pairingOrigin = process.platform === "win32" ? process.env.MONITORIA_VIP_EDITOR_PAIRING_ORIGIN : undefined;
const editorKey = (pairingOrigin || ocrExecutable) && randomBytes(32).toString("base64url");
let installation;
let pairingBusy = false;
if (pairingOrigin) {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [fileURLToPath(new URL("../../agent/src/vip-mosaic/windows-onboarding.ts", import.meta.url))],
    platform: "node", format: "esm", bundle: true, write: false,
  });
  const { openWindowsVipMosaicInstallation } = await import("data:text/javascript;base64," + Buffer.from(bundle.text).toString("base64"));
  installation = () => openWindowsVipMosaicInstallation(pairingOrigin);
}

async function pair(request, reply) {
  if (request.headers["content-type"] !== "text/plain" || request.headers["content-length"] !== "43") {
    reply.writeHead(400).end(); return;
  }
  if (pairingBusy) { reply.writeHead(429).end(); return; }
  let input = "";
  pairingBusy = true;
  const deadline = setTimeout(() => request.destroy(), 5000);
  try {
    for await (const chunk of request) {
      input += chunk.toString("ascii");
      if (input.length > 43) { reply.writeHead(400).end(); return; }
    }
    clearTimeout(deadline);
    if (!/^[A-Za-z0-9_-]{43}$/.test(input)) { reply.writeHead(400).end(); return; }
    await (await installation()).pair(input);
    reply.writeHead(204, { "Cache-Control": "no-store" }).end();
  } catch (error) {
    if (!reply.destroyed) reply.writeHead(error?.message === "vip_request_denied" ? 403 : 503).end();
  } finally {
    clearTimeout(deadline);
    pairingBusy = false;
  }
}

const [{ outputFiles }, html] = await Promise.all([
  build({
    entryPoints: [fileURLToPath(new URL("./simulator.ts", import.meta.url))],
    platform: "browser",
    bundle: true,
    write: false,
  }),
  readFile(new URL("./index.html", import.meta.url)),
]);

const files = new Map([
  ["/", ["text/html; charset=utf-8", html]],
  ["/simulator.js", ["text/javascript; charset=utf-8", outputFiles[0].contents]],
]);
const server = createServer((request, response) => {
  const host = `127.0.0.1:${server.address().port}`;
  if (request.headers.host !== host) { response.writeHead(403).end(); return; }
  const sameOrigin = request.headers.origin === `http://${host}` && request.headers["sec-fetch-site"] === "same-origin";
  if (request.method === "POST" && (request.url === "/pair-installation" || request.url === "/local-ocr")) {
    const key = request.headers["x-monitoria-editor-key"];
    if (!editorKey || (request.url === "/pair-installation" ? !installation : !localOcr)) {
      response.writeHead(404).end(); return;
    }
    if (!sameOrigin || typeof key !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(key) ||
        !timingSafeEqual(Buffer.from(key), Buffer.from(editorKey))) {
      response.writeHead(403).end(); return;
    }
    if (request.url === "/pair-installation") void pair(request, response);
    else void localOcr(request, response);
    return;
  }
  const resource = files.get((request.url ?? "").split("?")[0]);
  if (!resource || request.method !== "GET") { response.writeHead(404).end(); return; }
  response.writeHead(200, {
    "Content-Type": resource[0], "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src blob: data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
  }).end(resource[1]);
});
server.listen(Number(process.env.VIP_SIMULATOR_PORT ?? 0), "127.0.0.1", () => {
  // Delivered only over the launch pipe. URL fragments never reach the HTTP server.
  const session = editorKey ? `#sessao=${editorKey}${pairingOrigin ? "&parear=1" : ""}` : "";
  process.stdout.write(`http://127.0.0.1:${server.address().port}/${session}\n`);
});

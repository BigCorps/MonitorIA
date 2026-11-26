import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { createMosaicLocalCapture } from "./local-capture.mjs";
import { createLocalOcr } from "./local-ocr.mjs";

const ocrExecutable = process.env.MONITORIA_VIP_OCR_EXECUTABLE;
const systemVariables = new Set(["path", "systemroot", "windir", "comspec", "tmp", "temp", "tmpdir", "lang", "tessdata_prefix"]);
const systemEnvironment = Object.fromEntries(Object.entries(process.env).filter(([name]) => systemVariables.has(name.toLowerCase())));
const captureExecutable = process.platform === "win32" ? process.env.MONITORIA_VIP_CAPTURE_EXECUTABLE : undefined;
const localCapture = captureExecutable && createMosaicLocalCapture(captureExecutable, systemEnvironment);
const localOcr = ocrExecutable && createLocalOcr({
  executable: ocrExecutable,
  language: process.env.MONITORIA_VIP_OCR_LANGUAGE,
  env: { ...systemEnvironment, OMP_THREAD_LIMIT: "1" },
});

// The Windows launcher supplies the approved backend origin. The browser
// cannot choose a destination or access the installation private key.
const pairingOrigin = process.platform === "win32" ? process.env.MONITORIA_VIP_EDITOR_PAIRING_ORIGIN : undefined;
const editorKey = (pairingOrigin || ocrExecutable || localCapture) && randomBytes(32).toString("base64url");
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

let registering = false;
async function configure(request, reply) {
  const settings = request.url === "/configuration";
  if (registering) { reply.writeHead(429).end(); return; }
  if (!settings && request.headers["content-type"] !== "application/json") {
    reply.writeHead(415).end(); return;
  }
  registering = true;
  const deadline = setTimeout(() => request.destroy(), 5000);
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > (settings ? 0 : 16000)) { reply.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    clearTimeout(deadline);
    const client = await installation();
    const body = settings ? null : JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const data = settings ? await client.configuration() : request.url === "/read-layout"
      ? await client.readLayout(body?.groupId) : await client.registerLayout(body);
    reply.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(data));
  } catch (error) {
    if (reply.destroyed) return;
    const status = error?.message === "vip_layout_missing" ? 404
      : error?.message === "vip_request_denied" ? 403
      : error?.message === "vip_layout_conflict" ? 409
      : error instanceof SyntaxError || error?.message === "invalid_vip_layout" ? 400 : 503;
    reply.writeHead(status).end();
  } finally {
    clearTimeout(deadline);
    registering = false;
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
  const captureRoute = ["/start-capture", "/capture-preview", "/capture-state"].includes(request.url);
  if (request.method === "POST" && (captureRoute ||
      ["/pair-installation", "/local-ocr", "/configuration", "/register-layout", "/read-layout"].includes(request.url))) {
    const key = request.headers["x-monitoria-editor-key"];
    const available = captureRoute ? localCapture : request.url === "/local-ocr" ? localOcr : installation;
    if (!editorKey || !available) {
      response.writeHead(404).end(); return;
    }
    if (!sameOrigin || typeof key !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(key) ||
        !timingSafeEqual(Buffer.from(key), Buffer.from(editorKey))) {
      response.writeHead(403).end(); return;
    }
    if (captureRoute) {
      if (request.headers["content-length"] !== "0") { response.writeHead(400).end(); return; }
      if (request.url === "/start-capture") {
        void localCapture.start(response).catch(() => { if (!response.destroyed) response.writeHead(503).end(); });
      } else if (request.url === "/capture-state") {
        const { ready, generation } = localCapture.state();
        response.writeHead(ready ? 200 : 204, { "Cache-Control": "no-store",
          "X-MonitorIA-Capture-Generation": String(generation) }).end();
      } else void localCapture.preview(response);
    } else if (request.url === "/pair-installation") void pair(request, response);
    else if (request.url === "/local-ocr") void localOcr(request, response);
    else void configure(request, response);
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
if (localCapture) process.once("exit", () => localCapture.stop());
server.listen(Number(process.env.VIP_SIMULATOR_PORT ?? 0), "127.0.0.1", () => {
  // Delivered only over the launch pipe. URL fragments never reach the HTTP server.
  const session = editorKey ? `#sessao=${editorKey}${pairingOrigin ? "&parear=1" : ""}${localCapture ? "&captura=1" : ""}` : "";
  process.stdout.write(`http://127.0.0.1:${server.address().port}/${session}\n`);
});

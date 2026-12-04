import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const work = await mkdtemp(path.join(tmpdir(), "vip-rc7-browser-"));
let runtime, browser, socket;
try {
  const build = spawn(process.execPath, ["scripts/build-vip-mosaic-desktop.mjs", work, "https://vip.monitoria.cam"], { stdio: "inherit" });
  assert.deepEqual(await once(build, "exit"), [0, null]);
  const profile = path.join(work, "browser");
  await symlink(path.resolve("node_modules"), path.join(work, "runtime/node_modules"), "junction");
  runtime = spawn(process.execPath, [path.join(work, "runtime/server.mjs")], {
    env: { ...process.env, MONITORIA_VIP_PACKAGED: "1", MONITORIA_VIP_OCR_EXECUTABLE: "test-only" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [line] = await once(runtime.stdout, "data");
  const url = new URL(line.toString().trim());
  const response = await fetch(url.origin);
  assert.match(response.headers.get("content-security-policy"), /style-src 'self';/);
  for (const [asset, canonical] of [["favicon.svg", "public/favicon.svg"], ["monitoria.ico", "installer/monitoria.ico"]]) {
    const icon = await fetch(new URL(asset, url));
    assert.equal(icon.status, 200);
    assert.deepEqual(Buffer.from(await icon.arrayBuffer()), await readFile(canonical));
  }
  assert.equal((await fetch(url.origin + "/simulador")).status, 404);
  assert.equal((await fetch(url.origin + "/desktop-state", { method: "POST" })).status, 403);
  browser = spawn(process.env.MONITORIA_VIP_CHROMIUM ?? "chromium", [
    "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking",
    "--no-proxy-server", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore" });
  let port;
  for (let i = 0; i < 80 && !port; i++) {
    port = (await readFile(path.join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0];
    if (!port) await wait(100);
  }
  assert.ok(port);
  const [tab] = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await once(socket, "open");

  let commandId = 0;
  const pending = new Map();
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++commandId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  let capture = "unavailable";
  let paired = false;
  let acceptedPayload;
  socket.addEventListener("message", (event) => {
    const result = JSON.parse(event.data);
    const command = pending.get(result.id);
    if (command) {
      pending.delete(result.id);
      if (result.error) command.reject(new Error(result.error.message));
      else command.resolve(result.result);
    }
    if (result.method !== "Fetch.requestPaused") return;
    const { requestId, request } = result.params;
    const route = new URL(request.url).pathname;
    let status = 200;
    let data = { capture, paired, connection: paired ? "connected" : "unpaired", monitoring: false };
    if (route === "/start-capture") { capture = "available"; status = 202; }
    if (route === "/pair-installation") { acceptedPayload = request.postData; paired = true; status = 204; }
    void send("Fetch.fulfillRequest", { requestId, responseCode: status,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      ...(status === 204 ? {} : { body: Buffer.from(JSON.stringify(data)).toString("base64") }),
    });
  });
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  async function until(expression) {
    for (let i = 0; i < 50; i++) {
      if (await evaluate(expression)) return;
      await wait(150);
    }
    throw new Error("Estado esperado não apareceu: " + expression);
  }
  async function screenshot(name) {
    if (!process.env.MONITORIA_VIP_SCREENSHOTS) return;
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(path.join(process.env.MONITORIA_VIP_SCREENSHOTS, name), Buffer.from(data, "base64"));
  }

  await send("Fetch.enable", { patterns: ["/desktop-state", "/start-capture", "/pair-installation"]
    .map((route) => ({ urlPattern: url.origin + route })) });
  await send("Emulation.setDeviceMetricsOverride", { width: 780, height: 440, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: url.href });
  await until("document.querySelector('#select-window')?.offsetHeight > 0");
  assert.equal(await evaluate("location.hash"), "");
  assert.equal(await evaluate("document.documentElement.scrollHeight"), 440);
  assert.equal(await evaluate("document.querySelector('#pairing').hidden"), true);
  assert.equal(await evaluate("[...document.styleSheets].some((sheet) => sheet.href?.endsWith('/desktop.css') && sheet.cssRules.length > 0)"), true);
  await screenshot("rc7-janela.png");

  await evaluate("document.querySelector('#select-window').click()");
  await until("document.querySelector('#pairing')?.offsetHeight > 0");
  await screenshot("rc7-pareamento.png");
  await evaluate("document.querySelector('#pairing-code').value = 'x'.repeat(43); document.querySelector('#pairing').requestSubmit()");
  await until("document.querySelector('#dashboard')?.offsetHeight > 0");
  assert.equal(acceptedPayload, "x".repeat(43));
  assert.equal(await evaluate("document.querySelector('#pairing-code').value"), "");
  assert.equal(await evaluate("document.body.innerText.includes('Monitoramento ativo')"), false);
  assert.equal(await evaluate("document.querySelector('#dashboard').origin"), "https://vip.monitoria.cam");
  await screenshot("rc7-painel.png");

  capture = "unavailable";
  await until("document.querySelector('#detail').textContent.includes('Imagem das câmeras indisponível')");
  assert.equal(await evaluate("document.querySelector('#pairing').hidden"), true);
  console.log("Desktop empacotado: seleção, pareamento, painel e recuperação de imagem verificados.");
} finally {
  socket?.close();
  for (const child of [browser, runtime]) {
    if (child && child.exitCode === null) { child.kill(); await once(child, "exit").catch(() => undefined); }
  }
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

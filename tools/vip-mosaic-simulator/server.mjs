import { randomBytes, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMosaicLocalCapture, encodeMosaicBgraJpeg, encodeMosaicSetupJpeg } from "./local-capture.mjs";
import { createDesktopSession } from "./desktop-session.mjs";
import { createOperationNotices, operationState } from "./operation-notices.mjs";
import { createMosaicAutonomousMonitor } from "./autonomous-monitor.mjs";
import { validateSetupMapSource } from "../../agent/src/vip-mosaic/setup-map.ts";
import { createMosaicMapSync } from "./setup-map-sync.mjs";
import { createMosaicSetupRuntime } from "./setup-runtime.mjs";
import { createLocalOcr, createMosaicScreenLabels } from "./local-ocr.mjs";

const packaged = process.env.MONITORIA_VIP_PACKAGED === "1";
const ocrExecutable = process.env.MONITORIA_VIP_OCR_EXECUTABLE;
const systemVariables = new Set(["path", "systemroot", "windir", "comspec", "tmp", "temp", "tmpdir", "lang", "tessdata_prefix"]);
const systemEnvironment = Object.fromEntries(Object.entries(process.env).filter(([name]) => systemVariables.has(name.toLowerCase())));
const captureExecutable = process.platform === "win32" ? process.env.MONITORIA_VIP_CAPTURE_EXECUTABLE : undefined;
const sessions = new Map();
const groups = new Map();
function makeSession() {
  const key = randomBytes(32).toString("base64url");
  sessions.set(key, {
    desktop: packaged ? createDesktopSession(() => installation()) : undefined,
    capture: captureExecutable && createMosaicLocalCapture(captureExecutable, packaged ? { ...systemEnvironment, MONITORIA_VIP_COMPACT_CAPTURE: "1" } : systemEnvironment),
    registering: false, liveMonitor: null, groupId: null, pinned: null,
    operational: { authorization: "unknown", issue: null, requestedRevision: null, appliedRevision: null },
  });
  return key;
}
const localOcr = ocrExecutable && createLocalOcr({
  executable: ocrExecutable,
  language: process.env.MONITORIA_VIP_OCR_LANGUAGE,
  env: { ...systemEnvironment, OMP_THREAD_LIMIT: "1" },
});

// The Windows launcher supplies the approved backend origin. The browser
// cannot choose a destination or access the installation private key.
const pairingOrigin = process.platform === "win32" ? process.env.MONITORIA_VIP_EDITOR_PAIRING_ORIGIN : undefined;
const editorKey = (pairingOrigin || ocrExecutable || captureExecutable) && makeSession();
let installation;
let startFixedMosaicDesktop;
let pairingBusy = false;
let verifyStartReference;
if (pairingOrigin && packaged) {
  const desktop = await import(new URL("./desktop.mjs", import.meta.url).href);
  installation = () => desktop.openWindowsVipMosaicInstallation(pairingOrigin);
  startFixedMosaicDesktop = desktop.startFixedMosaicDesktop;
  verifyStartReference = desktop.verifyStartReference;
} else if (pairingOrigin) {
  const { build } = await import("esbuild");
  const require = createRequire(import.meta.url);
  const sharpUrl = pathToFileURL(require.resolve("sharp")).href;
  const { outputFiles: [bundle] } = await build({
    entryPoints: [fileURLToPath(new URL("../../agent/src/vip-mosaic/windows-onboarding.ts", import.meta.url))],
    platform: "node", format: "esm", bundle: true, write: false,
    plugins: [{ name: "local-sharp", setup(builder) {
      builder.onResolve({ filter: /^sharp$/ }, () => ({ path: sharpUrl, external: true }));
    } }],
  });
  const desktop = await import("data:text/javascript;base64," + Buffer.from(bundle.text).toString("base64"));
  installation = () => desktop.openWindowsVipMosaicInstallation(pairingOrigin);
  startFixedMosaicDesktop = desktop.startFixedMosaicDesktop;
  verifyStartReference = desktop.verifyStartReference;
}

if (installation) {
  const open = installation;
  let client;
  installation = () => client ??= open().catch((error) => { client = undefined; throw error; });
}

const rootSession = sessions.get(editorKey);
const mapSync = rootSession?.capture && createMosaicMapSync(rootSession.capture);
const reconcile = mapSync && installation && createMosaicAutonomousMonitor({
  capture: rootSession.capture, mapSync, session: rootSession,
  async verify(map, reference, fresh, signal) {
    return !await validateSetupMapSource(map, reference, fresh, null, signal);
  },
  async preflight() {
    const { MONITORIA_VIP_FFMPEG: ffmpeg = "", MONITORIA_VIP_FFPROBE: ffprobe = "" } = process.env;
    if (![ffmpeg, ffprobe].every(path.isAbsolute)) throw new Error("mosaic_media_unavailable");
    await Promise.all([access(ffmpeg), access(ffprobe)]);
  },
  async start(client, map, frame, previousRevision, permission) {
    const { MONITORIA_VIP_FFMPEG: ffmpeg = "", MONITORIA_VIP_FFPROBE: ffprobe = "" } = process.env;
    const draft = { groupId: map.groupId, revision: map.revision, previousRevision, width: frame.width, height: frame.height,
      tiles: map.tiles.map(({ id, name, rect }) => ({ cameraId: id, name, rect, originalName: null })) };
    return startFixedMosaicDesktop({ draft, root: client.root, installation: client.installation, generation: frame.generation,
      reference: frame, ownerApproved: true, pilotApproved: true, authorizationDeadline: permission.authorizationDeadline,
      gpu: () => rootSession.capture.state().gpu, ffmpeg, ffprobe, env: systemEnvironment, encode: encodeMosaicBgraJpeg });
  },
});
const sum = (statuses, field) => statuses.reduce((total, status) => total + (Number(status[field]) || 0), 0);
const setup = installation && rootSession && createMosaicSetupRuntime({
  open: installation, capture: rootSession.capture, encode: encodeMosaicSetupJpeg,
  mapSync, reconcile,
  operational() {
    const active = [...sessions.values()];
    const statuses = active.flatMap((session) => session.liveMonitor ? [session.liveMonitor.status()] : []);
    const relevant = active.find((session) => session.operational.issue) ??
      active.find((session) => session.operational.requestedRevision) ?? rootSession;
    const lastDeliveryAtMs = Math.max(0, ...statuses.map((status) => status.lastDeliveredAtMs ?? 0)) || null;
    return { ...relevant.operational,
      authorization: statuses.some(({ authorizationIssue }) => authorizationIssue === "denied" || authorizationIssue === "expired")
        ? "unavailable" : relevant.operational.authorization,
      processed: sum(statuses, "processed"), dropped: sum(statuses, "dropped"), segmentsStarted: sum(statuses, "segmentsStarted"),
      segmentsCompleted: sum(statuses, "segmentsCompleted"), clipsRendered: sum(statuses, "clipsRendered"),
      pendingBatches: sum(statuses, "pendingBatches"), eventsDelivered: sum(statuses, "eventsDelivered"), lastDeliveryAtMs,
      errors: sum(statuses, "requestsFailed"),
    };
  },
});

function localOperationState() {
  return operationState(rootSession?.capture?.state(), rootSession?.liveMonitor?.status(),
    setup?.state(), rootSession?.operational);
}
if (packaged && process.send) {
  const notify = createOperationNotices((notice) => {
    if (process.connected) process.send({ notice }, () => undefined);
  });
  setInterval(() => notify(localOperationState()),5_000).unref();
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function pair(request, reply, session) {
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
    if (packaged && !await session.capture?.authorizedSnapshot(AbortSignal.timeout(1500))) {
      reply.writeHead(409).end(); return;
    }
    await (await installation()).pair(input);
    session.desktop?.markPaired();
    setup?.paired();
    reply.writeHead(204, { "Cache-Control": "no-store" }).end();
  } catch (error) {
    if (!reply.destroyed) reply.writeHead(error?.message === "vip_request_denied" ? 403 : 503).end();
  } finally {
    clearTimeout(deadline);
    pairingBusy = false;
  }
}

async function configure(request, reply, session) {
  const localCapture = session.capture;
  const statusOnly = request.url === "/pairing-status";
  const settings = statusOnly || request.url === "/configuration";
  if (session.registering) { reply.writeHead(429).end(); return; }
  if (!settings && request.headers["content-type"] !== "application/json") {
    reply.writeHead(415).end(); return;
  }
  session.registering = true;
  const starting = request.url === "/start-fixed-mosaic";
  function fail(issue, error = "vip_layout_conflict") {
    session.operational.issue = issue;
    throw new Error(error);
  }
  if (starting) session.operational = { ...session.operational, issue: null, requestedRevision: null };
  const deadline = setTimeout(() => request.destroy(), 5000);
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > (settings ? 0 : request.url === "/register-layout" ? 96 * 1024 : 16000)) { reply.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    clearTimeout(deadline);
    const client = await installation();
    const body = settings ? null : JSON.parse(Buffer.concat(chunks).toString("utf8"));
    let data;
    if (statusOnly) {
      try {
        await client.configuration();
        data = { paired: true, configurationAvailable: true };
      } catch {
        data = { paired: await client.pairingStatus(), configurationAvailable: false };
      }
    } else if (request.url === "/start-fixed-mosaic") {
      if (body?.approved !== true || !uuid.test(body.groupId) || !uuid.test(body.revision) ||
          !Number.isSafeInteger(body.generation)) fail("invalid_start_request", "invalid_vip_layout");
      session.operational.requestedRevision = body.revision;
      if (!localCapture?.state().ready) fail("capture_not_ready");
      const { MONITORIA_VIP_FFMPEG: ffmpeg = "", MONITORIA_VIP_FFPROBE: ffprobe = "" } = process.env;
      if (![ffmpeg, ffprobe].every(path.isAbsolute)) fail("media_unavailable");
      try { await Promise.all([access(ffmpeg), access(ffprobe)]); } catch { fail("media_unavailable"); }
      if (session.liveMonitor && !session.liveMonitor.status().revoked) fail("group_in_use");

      const permission = await client.installation.checkOperationalStartup(body.groupId, body.revision);
      session.operational.authorization = permission.authorization;
      if (permission.issue) fail(permission.issue,
        permission.issue === "authorization_denied" ? "vip_request_denied"
        : permission.issue === "configuration_unavailable" ? "vip_backend_unavailable" : "vip_layout_conflict");
      let draft;
      try { draft = await client.readLayout(body.groupId); } catch { fail("map_unavailable", "vip_layout_missing"); }
      if (draft.revision !== body.revision) fail("revision_changed");

      const pinned = session.pinned;
      if (pinned?.groupId !== draft.groupId || pinned.revision !== draft.revision ||
          pinned.generation !== body.generation) fail("reference_missing");
      const captured = await localCapture.authorizedSnapshot(AbortSignal.timeout(1_500),true);
      if (!captured || captured.generation !== pinned.generation) fail("capture_changed");
      const readLabels = ocrExecutable && createMosaicScreenLabels({ executable: ocrExecutable,
        language: process.env.MONITORIA_VIP_OCR_LANGUAGE, env: { ...systemEnvironment, OMP_THREAD_LIMIT: "1" }, tiles: draft.tiles });
      if (!await verifyStartReference(draft, pinned.reference, captured, readLabels)) fail("source_changed");

      const occupied = groups.get(draft.groupId);
      if (occupied && (occupied.liveMonitor === null || !occupied.liveMonitor.status().revoked)) fail("group_in_use");
      if (session.groupId && groups.get(session.groupId) === session) groups.delete(session.groupId);
      session.groupId = draft.groupId;
      session.liveMonitor = null;
      groups.set(draft.groupId, session);
      try {
        let monitor;
        try {
          monitor = await startFixedMosaicDesktop({
            draft: { ...draft, width: captured.evidence?.width ?? draft.width, height: captured.evidence?.height ?? draft.height },
            root: client.root, installation: client.installation, generation: pinned.generation,
            reference: captured.evidence ?? captured, ownerApproved: true, pilotApproved: true,
            authorizationDeadline: permission.authorizationDeadline, gpu: () => localCapture.state().gpu,
            encode: encodeMosaicBgraJpeg, ffmpeg, ffprobe, env: systemEnvironment, ...(readLabels ? { readLabels } : {}),
          });
        } catch { fail("processing_start_failed", "vip_processing_unavailable"); }
        if (!await localCapture.confirmSnapshot(captured, AbortSignal.timeout(1_500)) || !localCapture.attach(pinned.generation, monitor)) {
          await monitor.revoke();
          fail("capture_changed");
        }
        session.liveMonitor = monitor;
        session.operational.appliedRevision = draft.revision;
      } finally {
        if (!session.liveMonitor) groups.delete(draft.groupId);
      }
      data = { monitoring: true };
    } else if (request.url === "/fixed-mosaic-status") {
      data = { status: session.liveMonitor ? { ...session.liveMonitor.status(), capturePaused: !localCapture?.state().ready } : null };
    } else if (request.url === "/stop-fixed-mosaic") {
      localCapture?.stop();
      if (session.liveMonitor) await session.liveMonitor.revoke();
      session.liveMonitor = null;
      if (groups.get(session.groupId) === session) groups.delete(session.groupId);
      session.groupId = null;
      data = { monitoring: false };
    } else if (request.url === "/open-mosaic-group") {
      if (!localCapture) throw new Error("vip_layout_conflict");
      const configuration = await client.configuration();
      if (!configuration.fixedPilotApproved) throw new Error("vip_request_denied");
      if (sessions.size >= (configuration.policy?.groupLimit ?? 3)) throw new Error("vip_layout_conflict");
      data = { url: "/#sessao=" + makeSession() + "&parear=1&captura=1" };
    } else if (request.url === "/register-layout") {
      const { draft, reference } = body ?? {};
      if (!draft || !Number.isSafeInteger(reference?.generation) || !Number.isSafeInteger(reference?.sequence)) {
        throw new Error("invalid_vip_layout");
      }
      const pinned = session.pinned;
      const sameRevision = pinned?.groupId === draft.groupId && pinned?.revision === draft.revision;
      const snapshot = sameRevision && pinned.generation === reference.generation && pinned.reference.identity.sequence === reference.sequence
        ? pinned.reference : await localCapture?.reference(reference.generation, reference.sequence);
      if (!snapshot || snapshot.width !== draft.width || snapshot.height !== draft.height ||
          localCapture?.state().generation !== reference.generation) throw new Error("vip_layout_conflict");
      data = await client.registerLayout(draft);
      session.pinned = { groupId: data.groupId, revision: data.revision, generation: reference.generation, reference: snapshot };
    } else {
      data = settings ? await client.configuration() : await client.readLayout(body?.groupId);
    }
    reply.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(data));
  } catch (error) {
    if (starting && !session.operational.issue) session.operational.issue = error instanceof SyntaxError ? "invalid_start_request" : "request_failed";
    if (reply.destroyed) return;
    const status = error?.message === "vip_layout_missing" ? 404
      : error?.message === "vip_request_denied" ? 403
      : error?.message === "vip_layout_conflict" ? 409
      : error instanceof SyntaxError || error?.message === "invalid_vip_layout" ? 400 : 503;
    reply.writeHead(status).end();
  } finally {
    clearTimeout(deadline);
    session.registering = false;
    if (starting) setup?.wake();
  }
}

const [editor, html] = await Promise.all([
  packaged ? readFile(new URL("./desktop.js", import.meta.url)) : import("esbuild").then(async ({ build }) => {
    const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL("./simulator.ts", import.meta.url))],
      platform: "browser", bundle: true, write: false });
    return outputFiles[0].contents;
  }),
  readFile(new URL("./index.html", import.meta.url)),
]);

const files = new Map([["/", ["text/html; charset=utf-8", html]]]);
if (packaged) {
  files.set("/desktop.js", ["text/javascript; charset=utf-8", editor]);
  for (const [name, type] of [["monitoria.ico", "image/x-icon"], ["vip-favicon.svg", "image/svg+xml"], ["desktop.css", "text/css; charset=utf-8"]]) {
    files.set(`/${name}`, [type, await readFile(new URL(`./${name}`, import.meta.url))]);
  }
} else {
  files.set("/simulador", ["text/html; charset=utf-8", html]);
  files.set("/simulator.js", ["text/javascript; charset=utf-8", editor]);
}
const server = createServer((request, response) => {
  const host = `127.0.0.1:${server.address().port}`;
  if (request.headers.host !== host) { response.writeHead(403).end(); return; }
  const sameOrigin = request.headers.origin === `http://${host}` && request.headers["sec-fetch-site"] === "same-origin";
  const desktopState = packaged && request.url === "/desktop-state";
  const captureRoute = ["/start-capture", "/capture-preview", "/capture-state"].includes(request.url);
  if (request.method === "POST" && (desktopState || captureRoute ||
      ["/pair-installation", "/local-ocr", "/pairing-status", "/configuration", "/register-layout", "/read-layout", "/start-fixed-mosaic", "/fixed-mosaic-status", "/stop-fixed-mosaic", "/open-mosaic-group"].includes(request.url))) {
    const key = request.headers["x-monitoria-editor-key"];
    let session;
    if (sameOrigin && typeof key === "string" && /^[A-Za-z0-9_-]{43}$/.test(key)) {
      const input = Buffer.from(key);
      for (const [expected, candidate] of sessions) {
        if (timingSafeEqual(input, Buffer.from(expected))) session = candidate;
      }
    }
    if (!session) { response.writeHead(403).end(); return; }
    const localCapture = session.capture;
    if (desktopState) {
      if (request.headers["content-length"] !== "0" || !installation) { response.writeHead(400).end(); return; }
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ ...session.desktop.read(localCapture?.state(), session.liveMonitor?.status(), setup?.state()),
        operation: localOperationState() }));
      return;
    }
    const available = captureRoute ? localCapture : request.url === "/local-ocr" ? localOcr : installation;
    if (!available) { response.writeHead(404).end(); return; }
    if (captureRoute) {
      if (request.headers["content-length"] !== "0") { response.writeHead(400).end(); return; }
      if (request.url === "/start-capture") {
        void localCapture.start(response, packaged).catch(() => { if (!response.destroyed) response.writeHead(503).end(); });
      } else if (request.url === "/capture-state") {
        const { ready, generation } = localCapture.state();
        response.writeHead(ready ? 200 : 204, { "Cache-Control": "no-store",
          "X-MonitorIA-Capture-Generation": String(generation) }).end();
      } else void localCapture.preview(response);
    } else if (request.url === "/pair-installation") void pair(request, response, session);
    else if (request.url === "/local-ocr") void localOcr(request, response);
    else void configure(request, response, session);
    return;
  }
  const resource = files.get((request.url ?? "").split("?")[0]);
  if (!resource || request.method !== "GET") { response.writeHead(404).end(); return; }
  response.writeHead(200, {
    "Content-Type": resource[0], "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self'${packaged ? "" : " 'unsafe-inline'"}; connect-src 'self'; img-src 'self' blob: data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
    "X-Content-Type-Options": "nosniff",
  }).end(resource[1]);
});
if (process.send) {
  process.once("message", async (command) => {
    if (command !== "shutdown") return;
    setup?.close();
    server.close();
    server.closeAllConnections();
    const closing = [];
    for (const session of sessions.values()) {
      session.capture?.stop();
      if (session.liveMonitor) closing.push(session.liveMonitor.revoke());
    }
    await Promise.allSettled(closing);
    process.exit(0);
  });
}
process.once("exit", () => {
  for (const session of sessions.values()) session.capture?.stop();
});
server.listen(Number(process.env.VIP_SIMULATOR_PORT ?? 0), "127.0.0.1", () => {
  setup?.wake();
  // Delivered only over the launch pipe. URL fragments never reach the HTTP server.
  const session = editorKey ? `#sessao=${editorKey}${pairingOrigin ? "&parear=1" : ""}${captureExecutable ? "&captura=1" : ""}` : "";
  process.stdout.write(`http://127.0.0.1:${server.address().port}/${session}\n`);
});

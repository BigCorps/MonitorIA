import { createHash, randomUUID } from "node:crypto";
import { statfs } from "node:fs/promises";

export function createMosaicSetupRuntime({ open, capture, operational, encode, mapSync, reconcile, intervalMs = 10_000 }) {
  const controller = new AbortController();
  let timer;
  let inFlight = false;
  let wakeRequested = false;
  let failures = 0;
  let hadInterruption = false;
  let lastAvailable = false;
  let acknowledgedInterruption = null;
  let source;
  let sent = false;
  let pending;
  let receipt;
  const anchors = new Map();
  function retainAnchor(item) {
    if (!mapSync) return;
    anchors.set(item.preview.id, item.snapshot);
    if (anchors.size > 2) anchors.delete(anchors.keys().next().value);
  }
  let refresh;
  let paired = false;
  let policy = null;
  let connectivity = "checking";
  let delivery = "idle";

  function wake() {
    if (controller.signal.aborted) return;
    clearTimeout(timer);
    if (inFlight) { wakeRequested = true; return; }
    timer = setTimeout(run, 0);
    timer.unref();
  }

  async function run() {
    inFlight = true;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]);
    try {
      const client = await open();
      if (!paired && !await client.installation.pairingStatus(signal)) {
        connectivity = "unpaired";
        failures = 0;
        return;
      }
      paired = true;
      const native = capture?.state();
      const stamp = native?.capturedAtMs;
      const available = !!(native?.ready && stamp && Date.now() >= stamp && Date.now() - stamp <= 5_000);
      if (!source || source.generation !== native?.generation) {
        source = { id: randomUUID(), generation: native?.generation };
        pending = undefined;
        refresh = undefined;
        receipt = undefined;
        sent = false;
        anchors.clear();
        delivery = "idle";
      }
      const op = operational();
      const cpu = process.cpuUsage();
      const disk = await statfs(client.root).catch(() => null);
      const report = {
        version: "1.0.0-rc.7", source: source.id, capture: available ? "available" : native?.selecting ? "waiting" : "unavailable",
        captureIssue: available ? null : native?.interruption ?? "no_authorized_image",
        gpu: native?.gpu ?? "unknown", lastImageAtMs: available ? stamp : null, lastInterruptionAtMs: native?.lastInterruptionAtMs ?? null,
        recovery: failures > 0 || available && (hadInterruption || !!native?.lastInterruptionAtMs && native.lastInterruptionAtMs !== acknowledgedInterruption), delivery,
        operationalAuthorization: op.authorization, startupIssue: op.issue,
        requestedRevision: op.requestedRevision, appliedRevision: op.appliedRevision,
        ...(mapSync ? { configurationRevision: mapSync.current()?.revision ?? null } : {}),
        framesReceived: native?.received ?? 0, framesProcessed: op.processed, framesDropped: op.dropped,
        segmentsStarted: op.segmentsStarted, segmentsCompleted: op.segmentsCompleted, clipsRendered: op.clipsRendered,
        pendingBatches: op.pendingBatches, eventsDelivered: op.eventsDelivered, lastDeliveryAtMs: op.lastDeliveryAtMs,
        errors: failures + op.errors, cpuMicroseconds: cpu.user + cpu.system,
        residentBytes: process.memoryUsage.rss(), freeDiskBytes: disk ? disk.bavail * disk.bsize : null,
      };
      if (!available && lastAvailable) hadInterruption = true;
      lastAvailable = available;
      const reply = await client.installation.setupHeartbeat(report, signal);
      connectivity = "connected";
      policy = reply.policy ?? null;
      failures = 0;
      if (available) { hadInterruption = false; acknowledgedInterruption = native.lastInterruptionAtMs; }
      if (!reply.previewAllowed) { pending = undefined; receipt = undefined; delivery = "not_authorized"; return; }
      if (delivery === "not_authorized") delivery = "idle";
      if (pending && reply.previewId === pending.preview.id) {
        retainAnchor(pending);
        receipt = { id: reply.previewId };
        sent = true;
        pending = undefined;
        delivery = "received";
      }
      if (!reply.requestId) refresh = undefined;
      else if (!refresh || refresh.id !== reply.requestId) {
        refresh = { id: reply.requestId, afterSequence: capture?.state().sequence ?? 0 };
      }
      if (!available) return;
      if (mapSync && !refresh && sent) {
        // Setup synchronization is independent from heartbeat availability.
        await mapSync.exchange(client, source.id, anchors, signal).catch(() => undefined);
        await reconcile?.(client, signal).catch(() => undefined);
      }
      if (sent && !refresh) return;
      if (pending && (pending.preview.requestId !== reply.requestId ||
          !await capture.confirmSnapshot(pending.snapshot, signal))) pending = undefined;
      if (!pending) {
        const snapshot = await capture.authorizedSnapshot(signal);
        if (!snapshot || snapshot.generation !== source.generation ||
            (refresh && snapshot.identity.sequence <= refresh.afterSequence)) return;
        delivery = "encoding";
        const jpeg = await encode(snapshot);
        if (!await capture.confirmSnapshot(snapshot, signal)) { delivery = "capture_changed"; return; }
        if (jpeg.length > 256 * 1024) { delivery = "image_too_large"; return; }
        pending = { snapshot, preview: { id: randomUUID(), source: source.id, requestId: reply.requestId,
          capturedAtMs: snapshot.identity.capturedAtMs, jpeg: jpeg.toString("base64"),
          sha256: createHash("sha256").update(jpeg).digest("hex") } };
      }
      delivery = "sending";
      receipt = await client.installation.sendSetupPreview(pending.preview, signal);
      retainAnchor(pending);
      sent = true;
      pending = undefined;
      delivery = "received";
    } catch (error) {
      if (controller.signal.aborted) return;
      failures++;
      if (delivery === "encoding") delivery = "encoding_failed";
      else if (delivery === "sending") delivery = error?.message === "vip_request_denied" ? "rejected" : "retrying";
      else connectivity = "unavailable";
    } finally {
      inFlight = false;
      if (!controller.signal.aborted) {
        timer = setTimeout(run, wakeRequested ? 0 : Math.min(30_000, intervalMs * Math.max(1, 2 ** Math.min(2, failures))));
        timer.unref();
        wakeRequested = false;
      }
    }
  }

  return {
    wake,
    paired() { paired = true; connectivity = "connected"; wake(); },
    state: () => ({ paired, connection: connectivity, firstImageReceived: !!receipt, policy }),
    close() { controller.abort(); clearTimeout(timer); },
  };
}

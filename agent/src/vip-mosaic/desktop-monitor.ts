import { createMosaicTimingWindow } from "./performance.js";
import { randomUUID } from "node:crypto";
import { copyFile, link, mkdir, readFile, rm, statfs, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { MosaicAnalysisQueue, type VipMosaicQueuedBatch } from "./analysis-queue.js";
import { encodeMosaicRecording } from "./recording-encoder.js";
import { mosaicCropBounds } from "./layout.js";
import { cropMosaicEvidenceImage } from "./frame-crop.js";
import { MosaicEvidenceRenderer } from "./evidence.js";
import { openAuthorizedFixedMosaic } from "./fixed-mosaic.js";
import type { VipMosaicInstallation } from "./installation.js";
import { deliverVipMosaicMedia } from "./media-delivery.js";
import { MosaicMonitoringWindow } from "./monitoring.js";
import type { VipMosaicLayoutDraft } from "./register-layout.js";
import { createVerifiedMosaicCapture, type MosaicCapturePacket } from "./verified-capture.js";

const MAX_PENDING = 16;

type ReferenceFrame = Pick<MosaicCapturePacket, "width" | "height" | "data">;
type ReadLabels = NonNullable<Parameters<typeof openAuthorizedFixedMosaic>[0]["readLabels"]>;

function fixedLayout(draft: VipMosaicLayoutDraft) {
  return { ...draft, windowId: draft.groupId,
    tiles: draft.tiles.map(({ cameraId, rect }) => ({ cameraId, rect, sourceId: cameraId })) };
}

function originalNames(draft: VipMosaicLayoutDraft) {
  return Object.fromEntries(draft.tiles.flatMap(({ cameraId, originalName }) => originalName ? [[cameraId, originalName]] : []));
}

export async function verifyStartReference(draft: VipMosaicLayoutDraft, reference: ReferenceFrame,
  current: ReferenceFrame, readLabels?: ReadLabels) {
  const verifier = openAuthorizedFixedMosaic({ layout: fixedLayout(draft), reference,
    approval: { owner: true, pilot: true, fixedLayout: true }, originalNames: originalNames(draft), ...(readLabels ? { readLabels } : {}) });
  // The current frame must still match the confirmed immutable anchors. The
  // operational monitor will assess each subsequent frame against those anchors.
  const observed = await verifier.assess(current, AbortSignal.timeout(2_500)).catch(() => null);
  return observed?.content === "mosaic" && Object.values(observed.tiles).includes("consistent") &&
    Object.keys(verifier.state().tileSuspensionReasons).length === 0;
}

/** Per-group media and uploads stay under the Windows user's VIP profile. */
export async function startFixedMosaicDesktop(options: {
  draft: VipMosaicLayoutDraft;
  root: string;
  installation: VipMosaicInstallation;
  generation: number;
  reference: Pick<MosaicCapturePacket, "width" | "height" | "data">;
  ownerApproved: boolean;
  pilotApproved: boolean;
  authorizationDeadline?: string | null;
  gpu?: () => "unknown" | "hardware" | "warp";
  ffmpeg: string;
  ffprobe: string;
  h264Encoder?: "libopenh264" | "libx264";
  env: NodeJS.ProcessEnv;
  encode: (packet: MosaicCapturePacket) => Promise<Buffer>;
  readLabels?: NonNullable<Parameters<typeof openAuthorizedFixedMosaic>[0]["readLabels"]>;
}) {
  const { draft, installation, reference, generation, ffmpeg, ffprobe, env } = options;
  if (!options.ownerApproved || !options.pilotApproved) throw new Error("mosaic_fixed_approval_required");
  const layout = fixedLayout(draft);
  const fixed = openAuthorizedFixedMosaic({
    layout, reference, approval: { owner: true, pilot: true, fixedLayout: true },
    ...(options.readLabels ? { readLabels: options.readLabels } : {}),
    originalNames: originalNames(draft),
  });
  const root = path.join(options.root, "monitoring", draft.groupId, draft.revision);
  const media = path.join(root, "media");
  await mkdir(media, { recursive: true, mode: 0o700 });
  const storage = { root, restricted: true };
  const queue = await MosaicAnalysisQueue.open(storage);
  const abort = new AbortController();
  const analysisRatio = Math.min(1, 960 / layout.width, 540 / layout.height);
  const analysisSize = { width: Math.floor(layout.width * analysisRatio), height: Math.floor(layout.height * analysisRatio) };
  const h264Encoder = options.h264Encoder ?? "libopenh264";
  const timing = createMosaicTimingWindow();
  const renderer = new MosaicEvidenceRenderer({ ffmpeg, ffprobe, h264Encoder }, { ...storage, childEnv: env, timing: timing.add });


  type Pending = VipMosaicQueuedBatch & { representative: Record<string, number> };
  const folder = (id: string) => path.join(media, id);
  let processing = false;
  let quiescing = false;
  let deliveryFailed = false;
  let requestsFailed = 0;
  let eventsDelivered = 0;
  async function committedCount() {
    let count = 0;
    for (const id of await queue.list()) {
      if (await readFile(path.join(folder(id), "authorized"), "utf8").catch(() => null) === id) count++;
    }
    return count;
  }
  let pendingBatches = await committedCount();
  let lastDeliveredAtMs: number | null = null;
  let reporting = false;
  const approvalDeadline = (end?: string | null) =>
    performance.now() + Math.min(60_000, end ? Date.parse(end) - Date.now() : 60_000);
  let approvalUntil = approvalDeadline(options.authorizationDeadline);
  let approvalCheck: Promise<boolean> | undefined;
  let authorizationIssue: "denied" | "expired" | "group_changed" | "backend_unavailable" | undefined;

  function refreshApproval() {
    if (abort.signal.aborted || capture.state().revoked) return Promise.resolve(false);
    if (approvalCheck) return approvalCheck;
    approvalCheck = installation.configuration().then((current) => {
      if (abort.signal.aborted || capture.state().revoked) return false;
      if (current.fixedPilotApproved !== true ||
          !current.groups.some(({ id, revision, cameraIds }) => id === draft.groupId && revision === draft.revision &&
            cameraIds.length === layout.tiles.length && layout.tiles.every(({ cameraId }, index) =>
              cameraId === cameraIds[index] && current.cameras.some(({ id: authorizedId }) => authorizedId === cameraId)))) {
        authorizationIssue = current.fixedPilotApproved !== true ? "denied" : "group_changed";
        void deactivate().catch(() => undefined);
        return false;
      }
      if (!approvalValid()) return false;
      approvalUntil = approvalDeadline(current.policy?.activeUntil);
      authorizationIssue = undefined;
      return true;
    }, (error: unknown) => {
      if (abort.signal.aborted || capture.state().revoked) return false;
      requestsFailed++;
      authorizationIssue = error instanceof Error && error.message === "vip_request_denied" ? "denied" : "backend_unavailable";
      if (authorizationIssue === "denied") void deactivate().catch(() => undefined);
      return false;
    }).finally(() => { approvalCheck = undefined; });
    return approvalCheck;
  }

  function approvalValid() {
    if (abort.signal.aborted || capture.state().revoked) return false;
    if (performance.now() < approvalUntil) return true;
    authorizationIssue = "expired";
    void deactivate().catch(() => undefined);
    return false;
  }
  async function flush() {
    if (processing || abort.signal.aborted || capture.state().revoked) return;
    processing = true;
    try {
      if (!await refreshApproval()) return;
      let failed = false;
      for (const id of await queue.newestFirst()) {
        abort.signal.throwIfAborted();
        try {
          const committed = await readFile(path.join(folder(id), "authorized"), "utf8").catch(() => null);
          if (committed !== id) continue;
          const metadata = JSON.parse(await readFile(path.join(folder(id), "media.json"), "utf8")) as Pending;
          const analyzeStarted = performance.now();
          const result = await queue.submit(id, installation, abort.signal);
          timing.add("evidenceUpload", performance.now() - analyzeStarted);
          if (result !== "analyzed") {
            failed = true;
            continue;
          }
          let complete = true;
          for (const event of metadata.events) {
            abort.signal.throwIfAborted();
            const { eventId, startsAtMs } = event;
            const peak = metadata.representative[eventId]!;
            const asset = (label: "start" | "peak" | "end" | "clip", capturedAtMs: number) => ({
              label, capturedAt: new Date(capturedAtMs).toISOString(),
              path: path.join(folder(id), eventId, label + (label === "clip" ? ".mp4" : ".jpg")),
            });
            try {
              const uploadStarted = performance.now();
              const receipt = await deliverVipMosaicMedia({ storage, installation, batchId: id, eventId, signal: abort.signal,
                assets: [asset("start", startsAtMs), asset("peak", peak), asset("end", event.frames.at(-1)!.capturedAtMs), asset("clip", startsAtMs)] });
              timing.add("evidenceUpload", performance.now() - uploadStarted);
              if (receipt.eventId) { eventsDelivered++; lastDeliveredAtMs = Date.now(); }
            } catch {
              requestsFailed++;
              complete = false;
            }
          }
          if (complete) {
            await queue.complete(id);
            await rm(folder(id), { recursive: true, force: true });
          } else failed = true;
        } catch {
          requestsFailed++;
          failed = true;
        }
      }
      deliveryFailed = failed;
    } catch {
      if (!abort.signal.aborted) deliveryFailed = true;
    } finally {
      pendingBatches = await committedCount().catch(() => pendingBatches);
      processing = false;
    }
  }

  const monitor = await MosaicMonitoringWindow.open({
    layout, renderer, storage, analysisSize, timing: timing.add, mode: "fixed", minimumMotionPercent: 3,
    async hasMediaCapacity() {
      if (await committedCount() >= MAX_PENDING) return false;
      const disk = await statfs(root).catch(() => null);
      return !!disk && disk.bavail * disk.bsize >= 512 * 1024 * 1024;
    },
    async decodeLuma(jpeg, width, height) {
      const { data, info } = await sharp(jpeg, { limitInputPixels: 3840 * 2160 }).resize(width,height,{ fit: "fill" }).toColourspace("b-w")
        .raw().toBuffer({ resolveWithObject: true });
      if (info.width !== width || info.height !== height || info.channels !== 1) throw new Error("mosaic_invalid_luma");
      return data;
    },
    encodeSegment: (frames, capturedAtMs) => encodeMosaicRecording({
      root, ffmpeg, encoder: h264Encoder, env, frames, capturedAtMs, signal: abort.signal, timing: timing.add,
    }),
    async onEvidence() { throw new Error("mosaic_requires_grouped_delivery"); },
    async onSegment(items, signal, confirmConsent) {
      for (let offset = 0; offset < items.length; offset += 8) {
        signal.throwIfAborted();
        if (await committedCount() >= MAX_PENDING) throw new Error("mosaic_pending_queue_full");
        const batchId = randomUUID();
        const pending: Pending = { batchId, groupId: draft.groupId, revision: draft.revision, events: [], representative: {} };
        try {
          for (const item of items.slice(offset, offset + 8)) {
            const eventId = randomUUID();
            const { startsAtMs, endsAtMs, cameraId, representativeAtMs, evidence, snapshots } = item;
            const directory = path.join(folder(batchId), eventId);
            await mkdir(directory, { recursive: true, mode: 0o700 });
            const copyStarted = performance.now();
            await copyFile(evidence.clip, path.join(directory, "clip.mp4"));
            timing.add("evidenceDisk", performance.now() - copyStarted);
            const tile = layout.tiles.find((entry) => entry.cameraId === cameraId)!;
            const frames = [];
            for (const [index, snapshot] of snapshots.entries()) {
              const destination = path.join(directory, ["start.jpg", "peak.jpg", "end.jpg"][index]!);
              const cropStarted = performance.now();
              const image = cropMosaicEvidenceImage(snapshot.jpeg, tile.rect, layout.width, layout.height);
              let bytes: Buffer | undefined;
              // 24 images at 80 KiB stay within the 2 MiB decoded request budget.
              for (const quality of [72, 54, 36]) {
                bytes = await image.clone().jpeg({ quality }).toBuffer();
                if (bytes.length <= 80 * 1024) break;
              }
              if (!bytes || bytes.length > 80 * 1024) {
                bytes = await image.clone().resize({width: 640, withoutEnlargement: true}).jpeg({ quality: 36 }).toBuffer();
              }
              if (bytes.length > 80 * 1024) throw new Error("mosaic_evidence_frame_over_budget");
              timing.add("photoCrop", performance.now() - cropStarted);
              const diskStarted = performance.now();
              await writeFile(destination, bytes, { flag: "wx" });
              timing.add("evidenceDisk", performance.now() - diskStarted);
              frames.push({ capturedAtMs: snapshot.capturedAtMs, path: destination });
            }
            pending.representative[eventId] = representativeAtMs;
            pending.events.push({ eventId, cameraId, startsAtMs, endsAtMs, frames });
          }
          await writeFile(path.join(folder(batchId), "media.json"), JSON.stringify(pending), { flag: "wx", flush: true });
          signal.throwIfAborted();
          if (!await confirmConsent()) throw new Error("mosaic_monitoring_consent_revoked");
          await queue.stage(pending);
          const marker = path.join(folder(batchId), "authorization.pending");
          await writeFile(marker, batchId, { flag: "wx", flush: true });
          if (!await confirmConsent()) throw new Error("mosaic_monitoring_consent_revoked");
          signal.throwIfAborted();
          // The publisher only reads committed batches. A crash during the
          // consent check cannot turn an unfinished staging record into work.
          await link(marker, path.join(folder(batchId), "authorized"));
          pendingBatches++;
        } catch (error) {
          await queue.complete(batchId);
          await rm(folder(batchId), { recursive: true, force: true });
          throw error;
        }
      }
      void flush();
    },
  });

  const capture = createVerifiedMosaicCapture({ layout, generation, monitor, fixed, encode: options.encode, timing: timing.add });
  const timer = setInterval(() => {
    if (!approvalValid()) return;
    if (processing) void refreshApproval().catch(() => undefined);
    else void flush();
  }, 10_000);
  timer.unref();
  const healthTimer = options.gpu ? setInterval(async () => {
    if (reporting || !approvalValid()) return;
    reporting = true;
    try {
      const { observing, revoked, received, processed, dropped } = capture.state();
      const { skippedSegments: _skipped, ...recording } = monitor.state;
      const cpu = process.cpuUsage();
      const disk = await statfs(root).catch(() => null);
      await installation.reportDiagnostics({
        ...recording, version: "1.0.0-rc.7", groupId: draft.groupId, revision: draft.revision,
        observing, revoked, reconfirm: fixed.state().reconfirm, suspensionReason: fixed.state().suspensionReason,
        resolutions: Object.fromEntries(layout.tiles.map(({ cameraId, rect }) => {
          const { width, height } = mosaicCropBounds(rect, layout.width, layout.height);
          return [cameraId, { width, height }];
        })),
        tileSuspensionReasons: fixed.state().tileSuspensionReasons, tileMetrics: fixed.state().tileMetrics, gpu: options.gpu!(),
        received, processed, dropped, pendingBatches: await committedCount(),
        requestsFailed, eventsDelivered, lastDeliveredAtMs, deliveryFailed, authorizationIssue,
        residentBytes: process.memoryUsage.rss(), cpuMicroseconds: cpu.user + cpu.system,
        freeDiskBytes: disk ? disk.bavail * disk.bsize : null,
        timings: timing.summary(),
      }, abort.signal);
    } catch {
      // Monitoring is independent of diagnostic transport and storage.
    } finally { reporting = false; }
  }, 30_000) : undefined;
  healthTimer?.unref();
  function deactivate() { clearInterval(timer); clearInterval(healthTimer); abort.abort(); return capture.revoke(); }
  return {
    offer(packet: MosaicCapturePacket) {
      if (!approvalValid() || quiescing) return;
      if (!packet.authorize) {
        void deactivate().catch(() => undefined);
        return;
      }
      capture.offer(packet);
    },
    interrupt: capture.interrupt,
    async quiesce() {
      quiescing = true;
      capture.interrupt();
      if (monitor.rendering) return false;
      if (!processing && await committedCount() === 0) return true;
      if (!processing) void flush();
      return false;
    },
    async resume() {
      if (!quiescing || !await refreshApproval()) return;
      quiescing = false;
    },
    revoke: deactivate,
    status: () => ({ ...fixed.state(), authorizationIssue, deliveryFailed, ...capture.state(), ...monitor.state,
      pendingBatches, requestsFailed, eventsDelivered, lastDeliveredAtMs }),
  };
}

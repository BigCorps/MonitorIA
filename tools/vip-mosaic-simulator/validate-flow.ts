import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import sharp from "sharp";
import { PersistentEventQueue } from "../../agent/src/queue";
import { deliverVipMosaicMedia } from "../../agent/src/vip-mosaic/media-delivery";
import { MosaicAnalysisQueue, type VipMosaicQueuedBatch } from "../../agent/src/vip-mosaic/analysis-queue";
import type { VipMosaicEvidenceBatch } from "../../agent/src/vip-mosaic/installation";
import type { LocalMotionEvent } from "../../agent/src/types";
import { encodeMosaicRecording } from "../../agent/src/vip-mosaic/recording-encoder";
import { MosaicEvidenceRenderer, mosaicEvidenceCrop } from "../../agent/src/vip-mosaic/evidence";
import { createMosaicTimingWindow } from "../../agent/src/vip-mosaic/performance";
import { openAuthorizedFixedMosaic } from "../../agent/src/vip-mosaic/fixed-mosaic";
import { createVerifiedMosaicCapture, type MosaicSourceReceipt } from "../../agent/src/vip-mosaic/verified-capture";
import { encodeMosaicBgraJpeg, readMosaicEditorStream } from "./local-capture.mjs";
import { MosaicMonitoringWindow, MOSAIC_SAMPLE_MS } from "../../agent/src/vip-mosaic/monitoring";
import type { MosaicWindow } from "../../agent/src/vip-mosaic/layout";
import { EmptySceneComplexity } from "../../src/contracts/scene-intelligence";
import type { validateMosaicVisionResponse } from "../../src/vision/vip-mosaic";
import { createMosaicVisionPreparer } from "../../src/vision/vip-mosaic-provider";
import { estimateVisionCostBreakdown } from "../../src/vision/cost";
import { configuredMonitoriaVisionModel, VIP_LING_MODEL } from "../../src/ai/model-policy";
import { simulatorChildEnvironment, withSimulatorBrowser, type SimulatorFrame } from "./browser-capture";
import { openValidationLedger, simulatorUuid } from "./validation-ledger";

const presets = {
  "1": ["1x1"], "4": ["2x2"], "6": ["2x3"], "9": ["3x3"], "12": ["3x4"],
  "16": ["4x4"], "24": ["4x6"], "32": ["4x8"], "64": ["8x8"],
} as const;
const benchmarkStarted = performance.now();
const cpuStarted = process.cpuUsage();
const rawCount = process.argv[2] ?? "12";
if (!Object.hasOwn(presets, rawCount)) throw new Error("use 1, 4, 6, 9, 12, 16, 24, 32 ou 64");
const count = rawCount as keyof typeof presets;
const modes = process.argv.slice(3);
const paid = modes[0] === "--paid-calls";
const homologation = process.env.MONITORIA_VIP_GATE5_HOMOLOGATION === "1";
const split = process.env.MONITORIA_VIP_GATE5_SPLIT === "1";
const heightRequested = Number(process.env.MONITORIA_VIP_EVIDENCE_RASTER ?? 540);
assert.ok([540,1080,1440,2160].includes(heightRequested));
const paced = process.env.MONITORIA_VIP_GATE7_PACED === "1";
let overCadence = 0;
const autonomous = process.env.MONITORIA_VIP_GATE6 === "1";
const dense = process.env.MONITORIA_VIP_GATE5_DENSE === "1";
assert.ok(!split || count === "64");
const windows = split ? ["4x8", "4x8"] : presets[count];
const callCap = paid ? Number(modes[1]) : 0;
if (paid ? modes.length !== 2 || !Number.isSafeInteger(callCap) || callCap < 1 || callCap > 8 : modes.length !== 0) {
  throw new Error("use [--paid-calls 1..8]");
}
if (paid) {
  if (callCap < Math.ceil(Number(count) / (dense ? 16 : 32))) throw new Error("o teto não cobre uma chamada por grupo");
  const key = configuredMonitoriaVisionModel("vip") === VIP_LING_MODEL ? "DEEPINFRA_API_KEY" : "OPENAI_API_KEY";
  if (!process.env[key]?.trim()) throw new Error(`missing ${key}`);
}

const root = await mkdtemp(path.join(tmpdir(), "monitoria-vip-flow-"));
const queueLayout = { root, queueDirectory: path.join(root, "queue") };
const childEnv = simulatorChildEnvironment();
const ffmpeg = process.env.MONITORIA_VIP_TEST_FFMPEG ?? "ffmpeg";
const ffprobe = process.env.MONITORIA_VIP_TEST_FFPROBE ?? "ffprobe";
const encoder = process.env.MONITORIA_VIP_TEST_FFMPEG ? "libopenh264" : "libx264";
const layouts: MosaicWindow[] = [];
let db: Awaited<ReturnType<typeof openValidationLedger>> | undefined;
const eventGroup = new Map<string, string>();
const expectedMotion = new Set<string>();
const clips = new Map<string, string>();
const receiptRows: object[] = [];
const resultRows: ReturnType<typeof validateMosaicVisionResponse> = [];

let mismatchStops = 0;
let capturedFrames = 0;
let outageChecks = 0;
let cameraSignalChecks = 0;
let setupImage: Buffer | undefined;
let segmentsCompleted = 0;
let localEvidenceBytes = 0;
const frameCosts: number[] = [];
const timing = createMosaicTimingWindow();
const fixedIdentityTiming = createMosaicTimingWindow();
let simulatedDrops = 0;
let evidenceBytes = 0;

// The simulator knows the source per tile at the same time it draws the
// scene. Only the raw pixels go through the native-format byte stream; the
// separate fixture receipt carries the identities for this exact frame.
function captureBridge(layout: MosaicWindow, monitor: MosaicMonitoringWindow) {
  const pipe = new PassThrough();
  const receipts = new Map<number, MosaicSourceReceipt>();
  let sequence = 0;
  let now = 0;
  let accepted: (() => void) | undefined;
  let fixed: ReturnType<typeof openAuthorizedFixedMosaic> | undefined;
  let fixedElapsed = 0;
  const bridge = createVerifiedMosaicCapture({
    layout, monitor, generation: 1, clock: () => now, timing: timing.add,
    async identify(reference) {
      const receipt = receipts.get(reference.sequence) ?? null;
      receipts.delete(reference.sequence);
      return receipt;
    },
    encode: encodeMosaicBgraJpeg,
  });
  const reading = readMosaicEditorStream(pipe, (frame) => {
    if (!frame) { void bridge.revoke(); return; }
    assert.ok(frame.identity);
    bridge.offer({ ...frame, ...frame.identity, generation: 1 });
    accepted?.();
  });
  void reading.catch(() => undefined);
  return {
    async sample(frame: SimulatorFrame, capturedAtMs: number, altered = false) {
      now = capturedAtMs;
      const { width, height } = layout;
      const prepareStarted = performance.now();
      const { data: rgb, info } = await sharp(Buffer.from(frame.jpeg, "base64"))
        .resize(width, height).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      assert.equal(info.channels, 3);
      const data = Buffer.allocUnsafe(width * height * 4);
      for (let from = 0, to = 0; to < data.length; from += 3, to += 4) {
        data[to] = rgb[from + 2]!;
        data[to + 1] = rgb[from + 1]!;
        data[to + 2] = rgb[from]!;
        data[to + 3] = 255;
      }
      timing.add("simulatorPrepare", performance.now() - prepareStarted);
      if (!altered) {
        const pixels = { width, height, data };
        fixed ??= openAuthorizedFixedMosaic({layout,reference:pixels,approval:{owner:true,pilot:true,fixedLayout:true}});
        const identityStarted = performance.now();
        await fixed.assess(pixels,AbortSignal.timeout(1_500));
        fixedElapsed = performance.now() - identityStarted;
        fixedIdentityTiming.add("identity",fixedElapsed);
      } else fixedElapsed = 0;
      const id = ++sequence;
      receipts.set(id, { sequence: id, capturedAtMs, width, height, generation: 1,
        windowId: frame.windowId, revision: frame.revision, content: frame.content,
        sha256: createHash("sha256").update(data).digest("hex"),
        tileSources: Object.fromEntries(frame.assignments.map(({ cameraId, sourceId }) => [cameraId, sourceId])),
      });
      if (altered) data[0] = data[0]! ^ 1;
      const header = Buffer.alloc(24);
      header.writeUInt32LE(width > 960 || height > 540 ? 0x3650564d : 0x3350564d, 0);
      header.writeUInt32LE(width, 4);
      header.writeUInt32LE(height, 8);
      header.writeUInt32LE(id, 12);
      header.writeBigUInt64LE(BigInt(capturedAtMs), 16);
      const transferStarted = performance.now();
      await Promise.race([
        new Promise<void>((resolve) => {
          accepted = resolve;
          pipe.write(header.subarray(0, 7));
          pipe.write(header.subarray(7));
          pipe.write(data);
        }),
        reading.then(() => { throw new Error("mosaic_fixture_capture_ended"); }),
      ]);
      accepted = undefined;
      timing.add("simulatorPipe", performance.now() - transferStarted);
      return bridge.drain();
    },
    fixedElapsed: () => fixedElapsed,
    async close() {
      simulatedDrops += bridge.state().dropped;
      pipe.end();
      await reading;
      await bridge.revoke();
    },
  };
}

function makeEvent(cameraId: string, change: number, start: number, end: number, peak: number, frameCount: number,
  evidence: Awaited<ReturnType<MosaicEvidenceRenderer["render"]>>, bytes: number): LocalMotionEvent {
  return {
    eventId: randomUUID(), cameraId: cameraId, cameraName: cameraId, sessionId: null,
    startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString(),
    localMetrics: {
      planCode: "intensive", peakMotionPercent: change, meanMotionPercent: change, rawPeakMotionPercent: change,
      durationSeconds: (end - start) / 1000, framesObserved: frameCount,
      configuredStartThreshold: 3, configuredContinueThreshold: 3, effectiveStartThreshold: 3, effectiveContinueThreshold: 3,
      noiseP50Percent: 0, noiseP90Percent: 0, noiseP95Percent: 0, ignoredPixelPercent: 0, autoIgnoredCellCount: 0,
      startConsecutiveFrames: 1, endConsecutiveFrames: 1, cooldownSeconds: 0, chapterMinimumSeconds: 1,
      chapterMaximumSeconds: 5, regionShiftThreshold: 0, dominantRegion: null,
      motionCentroidX: null, motionCentroidY: null, motionRegionCount: 0, motionSpreadPercent: 0, motionDensityPercent: 0,
      startMeanLuma: 0, maxDirectionalChangeRatio: 0, suppressedCameraNoiseSamples: 0, closeReason: "mosaic_segment",
    },
    frames: [{ label: "peak", frame: { path: evidence.image, width: evidence.width, height: evidence.height,
      capturedAt: new Date(peak).toISOString(), byteSize: bytes } }],
  };
}

try {
  const initialQueue = new PersistentEventQueue({ log: () => {}, layout: queueLayout });
  await initialQueue.open();
  assert.equal((await initialQueue.stats()).pending, 0);
  const renderer = new MosaicEvidenceRenderer({ ffmpeg, ffprobe, h264Encoder: encoder }, { root, restricted: true, childEnv, timing: timing.add });

  await withSimulatorBrowser(async ({ open, take, swap, loseSignal }) => {
    for (const [index, preset] of windows.entries()) {
      await open(index + 1, preset, dense, heightRequested > 540 ? heightRequested : undefined);
      const approval = await take(3);
      if (heightRequested === 540 && !split && (count === "64" || autonomous)) setupImage = Buffer.from(approval.jpeg,"base64");
      const { windowId, groupId, revision, assignments: tiles } = approval;
      const { width, height } = { width: Math.round(heightRequested*16/9), height: heightRequested };
      const layout: MosaicWindow = { windowId, groupId, revision, width, height, tiles };
      layouts.push(layout);
      const start = Date.now() - 10_000;
      const end = start + 8 * MOSAIC_SAMPLE_MS;
      const monitor = await MosaicMonitoringWindow.open({
        layout, renderer, storage: { root, restricted: true }, minimumMotionPercent: 3, timing: timing.add,
        analysisSize: {width: 960, height: 540},
        async decodeLuma(jpeg, width, height) {
          const luma = await sharp(jpeg, { limitInputPixels: 3840*2160 }).resize(width,height,{fit:"fill"})
            .toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
          assert.equal(luma.info.channels, 1);
          assert.equal(luma.info.width, width);
          assert.equal(luma.info.height, height);
          return luma.data;
        },
        encodeSegment: (frames, capturedAtMs) => encodeMosaicRecording({ root, ffmpeg, encoder, env: childEnv, frames, capturedAtMs, timing: timing.add }),
        async onEvidence({ cameraId, peakMotionPercent, startsAtMs, endsAtMs, representativeAtMs, framesObserved, evidence, snapshots }, signal) {
          signal.throwIfAborted();
          const bytes = (await stat(evidence.image)).size;
          const event = makeEvent(cameraId, peakMotionPercent, startsAtMs, endsAtMs, representativeAtMs, framesObserved, evidence, bytes);
          const clip = path.join(root, event.eventId + ".mp4");
          const crop = mosaicEvidenceCrop(layout.tiles.find((tile) => tile.cameraId === cameraId)!.rect, width, height);
          const cropStarted = performance.now();
          event.frames = await Promise.all(snapshots.map(async ({ jpeg, capturedAtMs }, index) => {
            const label = (["start", "peak", "end"] as const)[index]!;
            const file = path.join(root, event.eventId + "-" + label + ".jpg");
            const info = await sharp(jpeg).extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height })
              .jpeg({quality:72}).toFile(file);
            return { label, frame: { path: file, width: info.width, height: info.height,
              byteSize: info.size, capturedAt: new Date(capturedAtMs).toISOString() } };
          }));
          timing.add("photoCrop", performance.now() - cropStarted);
          const diskStarted = performance.now();
          await rename(evidence.clip, clip);
          assert.ok((await stat(clip)).size > 0);
          signal.throwIfAborted();
          assert.ok(await initialQueue.enqueue(event));
          timing.add("evidenceDisk", performance.now() - diskStarted);
          clips.set(event.eventId, clip);
          eventGroup.set(event.eventId, layout.groupId);
        },
      });
      const capture = captureBridge(layout, monitor);
      try {
        layout.tiles.forEach(({ cameraId }, position) => { if (position % (dense ? 2 : 4) === 0) expectedMotion.add(cameraId); });
        const cadenceStarted = performance.now();
        for (let i = 0; i < 8; i++) {
          if (paced) {
            const left = cadenceStarted + i * MOSAIC_SAMPLE_MS - performance.now();
            if (left > 0) await wait(left);
            else if (left < -100) overCadence++;
          }
          const captureStarted = performance.now();
          const frame = await take(3 + i / 2);
          timing.add("simulatorCapture", performance.now() - captureStarted);
          const sampleStarted = performance.now();
          const rows = await capture.sample(frame, start + i * MOSAIC_SAMPLE_MS);
          capturedFrames++;
          frameCosts.push(Math.max(0,performance.now() - sampleStarted - capture.fixedElapsed()));
          assert.ok(rows.every((row) => row.status === "available"));
        }
        await monitor.drain();
        assert.equal(monitor.state.skippedSegments, 0);
        assert.equal(monitor.state.processingFailed, false);
        assert.equal(monitor.state.segmentsCompleted, 1);
        segmentsCompleted += monitor.state.segmentsCompleted;
        if (layout.tiles.length < 2) continue;
        await loseSignal(true);
        const signalLost = await capture.sample(await take(6.9), end);
        assert.equal(signalLost[0]?.status, "black");
        assert.ok(signalLost.slice(1).every(({ status }) => status === "available"));
        await loseSignal(false, dense);
        const signalReturned = await capture.sample(await take(7.2), end + 500);
        assert.ok(signalReturned.every(({ status }) => status === "available"));
        cameraSignalChecks++;
        await swap();
        const swapped = await take(7);
        assert.equal(swapped.width, approval.width);
        assert.equal(swapped.revision, layout.revision);
        const unverified = await capture.sample(swapped, end + 1000, true);
        assert.ok(unverified.every(({ status }) => status === "unverified"));
        const changed = await capture.sample(swapped, end + 1500);
        assert.deepEqual(changed.filter((row) => row.status === "layout_changed").map((row) => row.cameraId),
          layout.tiles.slice(0, 2).map(({ cameraId }) => cameraId));
        assert.ok(changed.slice(2).every(({ status }) => status === "available"));
        await swap();
        const restored = await capture.sample(await take(7.5), end + 2000);
        assert.ok(restored.slice(0, 2).every(({ status }) => status === "layout_changed"));
        assert.ok(restored.slice(2).every(({ status }) => status === "available"));
        mismatchStops++;
      } finally {
        await capture.close();
      }
    }
  });

  const queue = new PersistentEventQueue({ log: () => {}, layout: queueLayout });
  await queue.open();
  const recovered = (await queue.stats()).pending;
  for (const file of await readdir(root)) {
    if (file.endsWith(".jpg") || file.endsWith(".mp4")) localEvidenceBytes += (await stat(path.join(root,file))).size;
  }
  assert.ok(recovered > 0);
  const entries = await queue.claimFair(64);
  assert.equal(entries.length, recovered);
  assert.deepEqual(new Set(entries.map(({ event }) => event.cameraId)), expectedMotion);
  const ledgerDirectory = paid ? await mkdtemp(path.join(tmpdir(), "monitoria-vip-usage-")) : undefined;
  if (ledgerDirectory) console.error(`Registro local de reservas e recibos em ${ledgerDirectory}`);
  db = await openValidationLedger({
    layouts, cameraLimit: Number(count), callCap: paid ? callCap : 8, ledgerDirectory, publication: true, managed: true, homologation, setupImage, autonomous, legacy: process.env.MONITORIA_VIP_GATE6_LEGACY === "1",
    prepare: (options) => async (batch) => {
      const invoke = paid ? await createMosaicVisionPreparer(options)(batch) : async () => {
        const first = batch[0]!;
        for (const item of batch) for (const frame of item.frames) {
          const bytes = await options.loadEvidence({ ...item, mediaRef: frame.mediaRef, expectedBytes: frame.bytes });
          assert.equal((await sharp(bytes).metadata()).format, "jpeg");
        }
        return {
          receipt: { organizationId: first.organizationId, groupId: first.groupId, callId: options.callId,
            providerResponseId: options.callId, provider: "fixture", model: "fixture", usage: null, latencyMs: 0, measuredCostMicrosUsd: null },
          payload: { cameras: batch.map(({ slot }) => ({ slot, event: {
            schemaVersion: "1.5", headline: "Abertura no quadro", primaryEventType: "scene_change", summary: "Cena de teste",
            observations: [], people: [], vehicles: [], objects: [], stateObservations: [], sessionSignals: [],
            entityRelations: [], sceneComplexity: EmptySceneComplexity, zoneIds: [], tags: [], confidence: 1,
            requiresReview: false, reviewReasons: [],
          } })) },
        };
      };
      return async () => {
        const response = await invoke();
        const { receipt } = response;
        receiptRows.push({ ...receipt, estimatedUsd: receipt.usage ? estimateVisionCostBreakdown(receipt.model, receipt.usage).totalCostUsd : null });
        return response;
      };
    },
  });

  let integrityScenarioChecked = false;
  let lastBatch: VipMosaicEvidenceBatch | undefined;
  for (const groupName of new Set(eventGroup.values())) {
    const groupId = simulatorUuid(groupName);
    const entriesForGroup = entries.filter(({ id }) => eventGroup.get(id) === groupName);
    for (let offset = 0; offset < entriesForGroup.length; offset += 8) {
      const group = entriesForGroup.slice(offset, offset + 8);
      const queued: VipMosaicQueuedBatch = {
        batchId: randomUUID(), groupId, revision: db.revision(groupId),
        events: group.map(({ event }) => ({
          eventId: event.eventId, cameraId: simulatorUuid(event.cameraId),
          startsAtMs: Date.parse(event.startedAt), endsAtMs: Date.parse(event.endedAt),
          frames: event.frames.map(({ frame }) => ({ capturedAtMs: Date.parse(frame.capturedAt), path: frame.path })),
        })),
      };
      const uploader = await MosaicAnalysisQueue.open({ root, restricted: true });
      await uploader.stage(queued);
      const recoveredUploader = await MosaicAnalysisQueue.open({ root, restricted: true });
      assert.ok((await recoveredUploader.list()).includes(queued.batchId));
      let sent: VipMosaicEvidenceBatch | undefined;
      const transport = { submitEvidence: (payload: VipMosaicEvidenceBatch) => {
        sent = payload;
        const started = performance.now();
        return db!.submit(payload).finally(() => timing.add("evidenceUpload", performance.now() - started));
      } };
      if (paid) assert.equal(await recoveredUploader.submit(queued.batchId, transport), "analyzed");
      else {
        if (!outageChecks) {
          await db.setPolicyState("paused");
          await assert.rejects(recoveredUploader.submit(queued.batchId, transport), /vip_request_denied/);
          assert.equal(Number((await db.delivered())?.receipts), 0);
          await db.setPolicyState("active");
          db.disconnectNextEvidence();
          await assert.rejects(recoveredUploader.submit(queued.batchId, transport));
          assert.ok((await recoveredUploader.list()).includes(queued.batchId));
          outageChecks++;
        }
        const concurrent = await Promise.all([
          uploader.submit(queued.batchId, transport), recoveredUploader.submit(queued.batchId, transport),
        ]);
        assert.ok(concurrent.includes("analyzed"));
        assert.ok(concurrent.every((status) => ["deferred", "awaiting_result", "analyzed"].includes(status)));
        assert.equal(await recoveredUploader.submit(queued.batchId, transport), "analyzed");
        assert.ok(sent);
        lastBatch = sent;
        await assert.rejects(db.submit({ ...sent, batchId: randomUUID() }), /vip_request_conflict/);
        await assert.rejects(db.submit({ ...sent, batchId: randomUUID(), events: [{ ...sent.events[0]!, cameraId: randomUUID() }] }), /vip_request_denied/);
        await assert.rejects(db.submit({ ...sent, batchId: randomUUID(), revision: randomUUID() }), /vip_request_denied/);
      }
      const results = await db.results(queued.batchId);
      assert.equal(results?.length, queued.events.length);
      assert.deepEqual(results?.map(({ eventId, cameraId }) => ({ eventId, cameraId })), queued.events.map(({ eventId, cameraId }) => ({ eventId, cameraId })));
      resultRows.push(...results!);
      for (const entry of group) {
        const { event } = entry;
        const clip = clips.get(event.eventId);
        assert.ok(clip);
        const media: Parameters<typeof deliverVipMosaicMedia>[0] = {
          storage: { root, restricted: true }, installation: db.installation, batchId: queued.batchId, eventId: event.eventId,
          assets: [
            ...event.frames.filter(({ label }) => label === "start" || label === "peak" || label === "end")
              .map(({ label, frame }) => ({ label: label as "start" | "peak" | "end", path: frame.path, capturedAt: frame.capturedAt })),
            { label: "clip" as const, path: clip, capturedAt: event.startedAt },
          ],
        };
        if (!paid && !integrityScenarioChecked) {
          const altered = { ...media, assets: media.assets.map((asset) => asset.label === "peak"
            ? { ...asset, capturedAt: new Date(Date.parse(asset.capturedAt) + 1).toISOString() } : asset) };
          await assert.rejects(deliverVipMosaicMedia(altered), /vip_request_conflict/);
          db.corruptNextPhoto();
          const pendingBefore = (await queue.stats()).pending;
          await assert.rejects(deliverVipMosaicMedia(media), /vip_request_conflict/);
          assert.equal((await queue.stats()).pending, pendingBefore);
          assert.equal(Number((await db.delivered())?.events), 0);
        }
        const uploadStarted = performance.now();
        const delivery = await deliverVipMosaicMedia(media);
        timing.add("evidenceUpload", performance.now() - uploadStarted);
        assert.equal(delivery.delivered, true);
        if (!paid && !integrityScenarioChecked) {
          const cameraId = simulatorUuid(event.cameraId);
          await db.setCameraMonitoring(cameraId, false);
          assert.deepEqual(await deliverVipMosaicMedia(media), delivery);
          await db.setCameraMonitoring(cameraId, true);
          integrityScenarioChecked = true;
        }
        assert.ok(await queue.complete(entry.id, entry.leaseToken));
      }
    }
  }
  assert.equal((await queue.stats()).pending, 0);
  let diagnosticBytes = 0;
  for (const layout of layouts) {
    const groupId = simulatorUuid(layout.groupId);
    const cameraSamples = layout.tiles.map(({ cameraId }, index) => ({
      cameraId: simulatorUuid(cameraId), status: index === 0 ? "black" : "available", motionPercent: index % 4 === 0 ? 25 : 0,
    }));
    const tileMetrics = Object.fromEntries(cameraSamples.map(({ cameraId }) => [cameraId, {
      anchorDistance: 10, competitorDistance: 130, temporalDistance: 6, consecutiveUnverified: 0, reason: null,
    }]));
    await db.installation.reportDiagnostics({
      version: "1.0.0-rc.7", groupId, revision: db.revision(groupId), cameraSamples, tileMetrics, gpu: "unknown",
      observing: true, revoked: false, reconfirm: false, received: capturedFrames, processed: capturedFrames, dropped: 0,
      lastFrameAgeMs: 0, segmentsStarted: segmentsCompleted, segmentsCompleted, quietSegments: 0, clipsRendered: recovered,
      segmentsDiscarded: { unavailable: 0, gap: 0, processing: 0, backlog: 0 },
      pendingBatches: 0, requestsFailed: outageChecks, eventsDelivered: recovered, lastDeliveredAtMs: Date.now(),
      residentBytes: process.memoryUsage().rss, cpuMicroseconds: process.cpuUsage().user, freeDiskBytes: null,
      processingFailed: false, deliveryFailed: false,
    }, AbortSignal.timeout(10_000));
    const stored = await db.diagnosticSize(groupId);
    assert.equal(stored?.samples, layout.tiles.length);
    diagnosticBytes += stored?.bytes ?? 0;
  }
  if (lastBatch && !paid) {
    assert.ok(await db.limitBudget(receiptRows.length * 0.01));
    assert.equal(await db.submit({ ...lastBatch, batchId: randomUUID(),
      events: [{ ...lastBatch.events[0]!, eventId: randomUUID() }],
    }), "deferred");
  }
  evidenceBytes = db.transferBytes();
  const delivery = await db.delivered();
  assert.equal(Number(delivery?.receipts), receiptRows.length);
  if (!paid) {
    assert.equal(Number(delivery?.events), recovered);
    assert.equal(Number(delivery?.photos), recovered * 3);
    assert.equal(Number(delivery?.clips), recovered);
    assert.equal(Number(delivery?.operational_pending), recovered);
  }
  const ledger = await db.overview();
  assert.equal(Number(ledger?.calls_recorded), receiptRows.length);
  console.log(JSON.stringify({ cameras: Number(count), groups: layouts.length, denseMotion: dense, channelSwapChecks: mismatchStops, scenarios: "barrier opening, same-resolution source swap",
    eventsRecovered: recovered, eventsPublished: Number(delivery?.events), individualPhotos: Number(delivery?.photos), individualVideos: clips.size, groupedResults: resultRows.length, paid, authorization: homologation ? "homologation" : "contract",
    databaseTransport: process.env.MONITORIA_VIP_GATE2_POSTGREST ? "PostgreSQL/PostgREST" : "PGlite",
    classifications: resultRows.reduce<Record<string, number>>((sum, row) => {
      const type = row.event.primaryEventType;
      sum[type] = (sum[type] ?? 0) + 1;
      return sum;
    }, {}),
    elapsedMs: Math.round(performance.now() - benchmarkStarted), harnessCpuUs: process.cpuUsage(cpuStarted),
    raster: { width: layouts[0]?.width, height: heightRequested },
    crop: mosaicEvidenceCrop(layouts[0]!.tiles[0]!.rect,layouts[0]!.width,heightRequested),
    paced, overCadence, simulatedDrops, timings: timing.summary(), fixedIdentityTimings: fixedIdentityTiming.summary(),
    capturedFrames, segmentsCompleted, outageChecks, cameraSignalChecks, localEvidenceBytes, evidenceBytes, diagnosticBytes,
    frameProcessingP95Ms: Math.round(frameCosts.sort((a, b) => a - b)[Math.ceil(frameCosts.length * 0.95) - 1] ?? 0),
    harnessMaxRssKiB: process.resourceUsage().maxRSS,
    setupMap: db.mapEvidence, autonomous: db.autoEvidence, ledger, receipts: receiptRows }, null, 2));
} finally {
  await db?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { PersistentEventQueue } from "../../agent/src/queue";
import { deliverVipMosaicMedia } from "../../agent/src/vip-mosaic/media-delivery";
import { MosaicAnalysisQueue, type VipMosaicQueuedBatch } from "../../agent/src/vip-mosaic/analysis-queue";
import type { VipMosaicEvidenceBatch } from "../../agent/src/vip-mosaic/installation";
import type { LocalMotionEvent } from "../../agent/src/types";
import { MosaicEvidenceRenderer } from "../../agent/src/vip-mosaic/evidence";
import { MosaicMonitoringWindow, MOSAIC_SAMPLE_MS } from "../../agent/src/vip-mosaic/monitoring";
import type { MosaicWindow } from "../../agent/src/vip-mosaic/layout";
import { EmptySceneComplexity } from "../../src/contracts/scene-intelligence";
import type { validateMosaicVisionResponse } from "../../src/vision/vip-mosaic";
import { createMosaicVisionPreparer } from "../../src/vision/vip-mosaic-provider";
import { estimateVisionCostBreakdown } from "../../src/vision/cost";
import { configuredMonitoriaVisionModel, VIP_LING_MODEL } from "../../src/ai/model-policy";
import { simulatorChildEnvironment, withSimulatorBrowser, type SimulatorFrame } from "./browser-capture";
import { openValidationLedger, simulatorUuid } from "./validation-ledger";

const run = promisify(execFile);
const presets = { "12": ["3x4"], "24": ["4x6"], "64": ["4x6", "4x6", "4x4"] } as const;
const count = process.argv[2] ?? "12";
if (count !== "12" && count !== "24" && count !== "64") throw new Error("use 12, 24 ou 64");
const modes = process.argv.slice(3);
const paid = modes[0] === "--paid-calls";
const callCap = paid ? Number(modes[1]) : 0;
if (paid ? modes.length !== 2 || !Number.isSafeInteger(callCap) || callCap < 1 || callCap > 8 : modes.length !== 0) {
  throw new Error("use [--paid-calls 1..8]");
}
if (paid) {
  if (callCap < presets[count].length) throw new Error("o teto não cobre uma chamada por grupo");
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

function observe(monitor: MosaicMonitoringWindow, frame: SimulatorFrame, capturedAtMs: number) {
  return monitor.accept({ ...frame, capturedAtMs, jpeg: Buffer.from(frame.jpeg, "base64"),
    tileSources: Object.fromEntries(frame.assignments.map(({ cameraId, sourceId }) => [cameraId, sourceId])),
  }, capturedAtMs);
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
  const renderer = new MosaicEvidenceRenderer({ ffmpeg, ffprobe, h264Encoder: encoder }, { root, restricted: true, childEnv });

  await withSimulatorBrowser(async ({ open, take, swap }) => {
    for (const [index, preset] of presets[count].entries()) {
      await open(index + 1, preset);
      const approval = await take(3);
      const { windowId, groupId, revision, width, height, assignments: tiles } = approval;
      const layout: MosaicWindow = { windowId, groupId, revision, width, height, tiles };
      layouts.push(layout);
      const start = Date.now() - 10_000;
      const end = start + 8 * MOSAIC_SAMPLE_MS;
      const monitor = await MosaicMonitoringWindow.open({
        layout, renderer, storage: { root, restricted: true }, minimumMotionPercent: 3,
        async decodeLuma(jpeg, width, height) {
          const luma = await sharp(jpeg, { limitInputPixels: 2_073_600 })
            .toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
          assert.equal(luma.info.channels, 1);
          assert.equal(luma.info.width, width);
          assert.equal(luma.info.height, height);
          return luma.data;
        },
        async encodeSegment(frames) {
          const segment = await mkdtemp(path.join(root, "simulator-media-"));
          try {
            for (const [i, jpeg] of frames.entries()) {
              await writeFile(path.join(segment, `frame-${i}.jpg`), jpeg, { flag: "wx", mode: 0o600 });
            }
            const out = path.join(segment, "segment.mp4");
            await run(ffmpeg, ["-v", "error", "-framerate", String(1_000 / MOSAIC_SAMPLE_MS),
              "-i", path.join(segment, "frame-%d.jpg"), "-an", "-c:v", encoder, "-pix_fmt", "yuv420p",
              "-threads", "2", out], { timeout: 30_000, env: childEnv });
            return await readFile(out);
          } finally {
            await rm(segment, { recursive: true, force: true });
          }
        },
        async onEvidence({ cameraId, peakMotionPercent, startsAtMs, endsAtMs, representativeAtMs, framesObserved, evidence }, signal) {
          signal.throwIfAborted();
          const bytes = (await stat(evidence.image)).size;
          const event = makeEvent(cameraId, peakMotionPercent, startsAtMs, endsAtMs, representativeAtMs, framesObserved, evidence, bytes);
          const clip = path.join(root, event.eventId + ".mp4");
          await rename(evidence.clip, clip);
          assert.ok((await stat(clip)).size > 0);
          signal.throwIfAborted();
          assert.ok(await initialQueue.enqueue(event));
          clips.set(event.eventId, clip);
          eventGroup.set(event.eventId, layout.groupId);
        },
      });
      try {
        layout.tiles.forEach(({ cameraId }, position) => { if (position % 4 === 0) expectedMotion.add(cameraId); });
        for (let i = 0; i < 8; i++) {
          const rows = await observe(monitor, await take(3 + i / 2), start + i * MOSAIC_SAMPLE_MS);
          assert.ok(rows.every((row) => row.status === "available"));
        }
        await monitor.drain();
        assert.deepEqual(monitor.state, { skippedSegments: 0, processingFailed: false });
        await swap();
        const swapped = await take(7);
        assert.equal(swapped.width, layout.width);
        assert.equal(swapped.revision, layout.revision);
        const changed = await observe(monitor, swapped, end);
        assert.deepEqual(changed.filter((row) => row.status === "layout_changed").map((row) => row.cameraId),
          layout.tiles.slice(0, 2).map(({ cameraId }) => cameraId));
        assert.ok(changed.slice(2).every(({ status }) => status === "available"));
        await swap();
        const restored = await observe(monitor, await take(7.5), end + 500);
        assert.ok(restored.slice(0, 2).every(({ status }) => status === "layout_changed"));
        assert.ok(restored.slice(2).every(({ status }) => status === "available"));
        mismatchStops++;
      } finally {
        await monitor.close();
      }
    }
  });

  const queue = new PersistentEventQueue({ log: () => {}, layout: queueLayout });
  await queue.open();
  const recovered = (await queue.stats()).pending;
  assert.ok(recovered > 0);
  const entries = await queue.claimFair(64);
  assert.equal(entries.length, recovered);
  assert.deepEqual(new Set(entries.map(({ event }) => event.cameraId)), expectedMotion);
  const ledgerDirectory = paid ? await mkdtemp(path.join(tmpdir(), "monitoria-vip-usage-")) : undefined;
  if (ledgerDirectory) console.error(`Registro local de reservas e recibos em ${ledgerDirectory}`);
  db = await openValidationLedger({
    layouts, cameraLimit: Number(count), callCap: paid ? callCap : 8, ledgerDirectory, publication: true,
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
  for (const groupName of new Set(eventGroup.values())) {
    const groupId = simulatorUuid(groupName);
    const group = entries.filter(({ id }) => eventGroup.get(id) === groupName);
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
      return db!.submit(payload);
    } };
    if (paid) assert.equal(await recoveredUploader.submit(queued.batchId, transport), "analyzed");
    else {
      const concurrent = await Promise.all([
        uploader.submit(queued.batchId, transport), recoveredUploader.submit(queued.batchId, transport),
      ]);
      assert.ok(concurrent.includes("analyzed"));
      assert.ok(concurrent.every((status) => ["deferred", "awaiting_result", "analyzed"].includes(status)));
      assert.equal(await recoveredUploader.submit(queued.batchId, transport), "analyzed");
      assert.ok(sent);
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
      const delivery = await deliverVipMosaicMedia(media);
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
  assert.equal((await queue.stats()).pending, 0);
  const delivery = await db.delivered();
  assert.equal(Number(delivery?.receipts), receiptRows.length);
  if (!paid) {
    assert.equal(Number(delivery?.events), recovered);
    assert.equal(Number(delivery?.photos), recovered);
    assert.equal(Number(delivery?.clips), recovered);
    assert.equal(Number(delivery?.operational_pending), recovered);
  }
  const ledger = await db.overview();
  assert.equal(Number(ledger?.calls_recorded), receiptRows.length);
  console.log(JSON.stringify({ cameras: Number(count), groups: mismatchStops, scenarios: "barrier opening, same-resolution source swap",
    eventsRecovered: recovered, eventsPublished: Number(delivery?.events), individualPhotos: recovered, individualVideos: clips.size, groupedResults: resultRows.length, paid,
    classifications: resultRows.reduce<Record<string, number>>((sum, row) => {
      const type = row.event.primaryEventType;
      sum[type] = (sum[type] ?? 0) + 1;
      return sum;
    }, {}),
    ledger, receipts: receiptRows }, null, 2));
} finally {
  await db?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

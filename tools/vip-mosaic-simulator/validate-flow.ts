import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { PersistentEventQueue } from "../../agent/src/queue";
import type { LocalMotionEvent } from "../../agent/src/types";
import { MosaicEvidenceRenderer } from "../../agent/src/vip-mosaic/evidence";
import { MosaicFrameMonitor, type MosaicTileSample } from "../../agent/src/vip-mosaic/frames";
import type { MosaicWindow } from "../../agent/src/vip-mosaic/layout";
import { MosaicRecordingBuffer } from "../../agent/src/vip-mosaic/recording-buffer";
import { EmptySceneComplexity } from "../../src/contracts/scene-intelligence";
import { executeMosaicVisionBatch, planMosaicVisionBatches, type validateMosaicVisionResponse } from "../../src/vision/vip-mosaic";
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

async function observe(monitor: MosaicFrameMonitor, frame: SimulatorFrame, capturedAtMs: number) {
  const luma = await sharp(Buffer.from(frame.jpeg, "base64"), { limitInputPixels: 2_073_600 })
    .toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
  assert.equal(luma.info.channels, 1);
  assert.equal(luma.info.width, frame.width);
  assert.equal(luma.info.height, frame.height);
  return monitor.accept({ ...frame, capturedAtMs, luma: luma.data, tileSources: Object.fromEntries(
    frame.assignments.map(({ cameraId, sourceId }) => [cameraId, sourceId])),
  }, capturedAtMs);
}

function makeEvent(sample: MosaicTileSample, start: number, end: number, frameCount: number,
  evidence: Awaited<ReturnType<MosaicEvidenceRenderer["render"]>>, bytes: number): LocalMotionEvent {
  const change = sample.changedPercent;
  return {
    eventId: randomUUID(), cameraId: sample.cameraId, cameraName: sample.cameraId, sessionId: null,
    startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString(),
    localMetrics: {
      planCode: "intensive", peakMotionPercent: change, meanMotionPercent: change, rawPeakMotionPercent: change,
      durationSeconds: (end - start) / 1000, framesObserved: frameCount,
      configuredStartThreshold: 3, configuredContinueThreshold: 3, effectiveStartThreshold: 3, effectiveContinueThreshold: 3,
      noiseP50Percent: 0, noiseP90Percent: 0, noiseP95Percent: 0, ignoredPixelPercent: 0, autoIgnoredCellCount: 0,
      startConsecutiveFrames: 1, endConsecutiveFrames: 1, cooldownSeconds: 0, chapterMinimumSeconds: 1,
      chapterMaximumSeconds: 5, regionShiftThreshold: 0, dominantRegion: null,
      motionCentroidX: null, motionCentroidY: null, motionRegionCount: 0, motionSpreadPercent: 0, motionDensityPercent: 0,
      startMeanLuma: 0, maxDirectionalChangeRatio: 0, suppressedCameraNoiseSamples: 0, closeReason: "simulator_segment",
    },
    frames: [{ label: "peak", frame: { path: evidence.image, width: evidence.width, height: evidence.height,
      capturedAt: new Date(start + 2000).toISOString(), byteSize: bytes } }],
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
      const monitor = new MosaicFrameMonitor(layout);
      const cap = await MosaicRecordingBuffer.open({ root, restricted: true, ...layout,
        cameraIds: layout.tiles.map(({ cameraId }) => cameraId), maximumAgeMs: 60_000,
        maximumBytes: 16 * 1024 * 1024, maximumSegments: 2 });
      const start = Date.now() - 10_000;
      const end = start + 4_000;
      const candidates = new Map<string, MosaicTileSample>();
      const verified = new Set(layout.tiles.map(({ cameraId }) => cameraId));
      const segment = await mkdtemp(path.join(root, "simulator-media-"));
      try {
        for (let i = 0; i < 8; i++) {
          const frame = await take(3 + i / 2);
          for (const row of await observe(monitor, frame, start + 500 * i)) {
            if (row.status !== "available") verified.delete(row.cameraId);
            if (row.changedPercent >= 3 && (candidates.get(row.cameraId)?.changedPercent ?? 0) < row.changedPercent) {
              candidates.set(row.cameraId, row);
            }
          }
          await writeFile(path.join(segment, `frame-${i}.jpg`), Buffer.from(frame.jpeg, "base64"), { flag: "wx", mode: 0o600 });
        }
        const out = path.join(segment, "segment.mp4");
        await run(ffmpeg, ["-v", "error", "-framerate", "2", "-i", path.join(segment, "frame-%d.jpg"),
          "-an", "-c:v", encoder, "-pix_fmt", "yuv420p", "-threads", "2", out], { timeout: 30_000, env: childEnv });
        assert.equal(verified.size, layout.tiles.length);
        await cap.append({ ...layout, startsAtMs: start, endsAtMs: end, verifiedCameraIds: [...verified] }, await readFile(out), end);
        layout.tiles.forEach(({ cameraId }, position) => { if (position % 4 === 0) expectedMotion.add(cameraId); });
        for (const sample of candidates.values()) {
          const evidence = await cap.use(sample.cameraId, start, end, end, (recording) =>
            renderer.render({ layout, recording, cameraId: sample.cameraId, startsAtMs: start, endsAtMs: end, representativeAtMs: start + 2000 }));
          const event = makeEvent(sample, start, end, 8, evidence, (await stat(evidence.image)).size);
          const clip = path.join(root, event.eventId + ".mp4");
          await rename(evidence.clip, clip);
          assert.ok((await stat(clip)).size > 0);
          assert.ok(await initialQueue.enqueue(event));
          clips.set(event.eventId, clip);
          eventGroup.set(event.eventId, layout.groupId);
        }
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
        await cap.close();
        await rm(segment, { recursive: true, force: true });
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
  const digest = new Map(await Promise.all(entries.map(async ({ event }) => [
    event.eventId, createHash("sha256").update(await readFile(event.frames[0]!.frame.path)).digest("hex"),
  ] as const)));

  const ledgerDirectory = paid ? await mkdtemp(path.join(tmpdir(), "monitoria-vip-usage-")) : undefined;
  if (ledgerDirectory) console.error(`Registro local de reservas e recibos em ${ledgerDirectory}`);
  db = await openValidationLedger({ layouts, cameraLimit: Number(count), callCap: paid ? callCap : 8, ledgerDirectory });
  const organizationId = db.organizationId;
  for (const groupName of new Set(eventGroup.values())) {
    const groupId = simulatorUuid(groupName);
    const group = entries.filter(({ id }) => eventGroup.get(id) === groupName);
    const scope = { organizationId, groupId, cameraIds: new Set(group.map(({ event }) => simulatorUuid(event.cameraId))) };
    const ledger = db.bind(groupId);
    const candidates = group.map(({ event }) => ({ organizationId, groupId, cameraId: simulatorUuid(event.cameraId), eventId: event.eventId,
      frames: event.frames.map(({ frame }) => ({ mediaRef: digest.get(event.eventId)!, capturedAtMs: Date.parse(frame.capturedAt), bytes: frame.byteSize })) }));
    for (const batch of planMosaicVisionBatches(scope, candidates, { maximumCameras: 12, maximumFrames: 24, maximumBytes: 4 * 1024 * 1024 })) {
      const callId = randomUUID();
      const prepare: Parameters<typeof executeMosaicVisionBatch>[0]["prepare"] = paid ? createMosaicVisionPreparer({
        callId, loadEvidence: async (source) => {
          const entry = group.find(({ event }) => event.eventId === source.eventId && simulatorUuid(event.cameraId) === source.cameraId);
          assert.ok(entry && source.organizationId === organizationId && source.groupId === groupId);
          const bytes = await readFile(entry.event.frames[0]!.frame.path);
          assert.equal(createHash("sha256").update(bytes).digest("hex"), source.mediaRef);
          return bytes;
        },
      }) : async (batch) => async () => ({
        receipt: { organizationId, groupId, callId, providerResponseId: callId, provider: "fixture", model: "fixture", usage: null,
          latencyMs: 0, measuredCostMicrosUsd: null },
        payload: { cameras: batch.map(({ slot }) => ({ slot, event: {
          schemaVersion: "1.5", headline: "Abertura no quadro", primaryEventType: "scene_change", summary: "Cena de teste",
          observations: [], people: [], vehicles: [], objects: [], stateObservations: [], sessionSignals: [],
          entityRelations: [], sceneComplexity: EmptySceneComplexity, zoneIds: [], tags: [], confidence: 1,
          requiresReview: false, reviewReasons: [],
        } })) },
      });
      assert.equal(await executeMosaicVisionBatch({
        batch, callId, prepare,
        reserve: ledger.reserve,
        recordReceipt: async (record) => {
          await ledger.recordReceipt(record);
          const { receipt } = record;
          receiptRows.push({ ...receipt, estimatedUsd: receipt.usage ? estimateVisionCostBreakdown(receipt.model, receipt.usage).totalCostUsd : null });
          await writeFile(path.join(root, callId + ".receipt.json"), JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
        },
        recordResults: async (id, results) => {
          await writeFile(path.join(root, id + ".results.json"), JSON.stringify(results), { flag: "wx", mode: 0o600 });
          for (const row of results) {
            resultRows.push(row);
            const entry = group.find(({ event }) => event.eventId === row.eventId);
            assert.ok(entry && clips.has(row.eventId));
            assert.ok(await queue.complete(entry.id, entry.leaseToken));
          }
        },
      }), "completed");
    }
  }
  assert.equal((await queue.stats()).pending, 0);
  const ledger = await db.overview();
  assert.equal(Number(ledger?.calls_recorded), receiptRows.length);
  console.log(JSON.stringify({ cameras: Number(count), groups: mismatchStops, scenarios: "barrier opening, same-resolution source swap",
    eventsRecovered: recovered, individualPhotos: recovered, individualVideos: clips.size, groupedResults: resultRows.length, paid,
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

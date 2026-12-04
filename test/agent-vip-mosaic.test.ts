import { suggestMosaicTiles } from "../agent/src/vip-mosaic/tile-detection";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MosaicEvidenceRenderer } from "../agent/src/vip-mosaic/evidence";
import { MosaicMonitoringWindow, MOSAIC_SAMPLE_MS } from "../agent/src/vip-mosaic/monitoring";
import { gridRects, mosaicPresets, pixelRect, suggestMosaicGrid, validateMosaicWindows, type MosaicPreset, type MosaicWindow } from "../agent/src/vip-mosaic/layout.js";
import { MosaicFrameMonitor, type MosaicCaptureFrame } from "../agent/src/vip-mosaic/frames.js";

function fixture(preset: MosaicPreset, group = "one", width = 640, height = 360): MosaicWindow {
  const [rows, columns] = mosaicPresets[preset];
  return {
    windowId: `window-${group}`, groupId: group, revision: "confirmed", width, height,
    tiles: gridRects(rows, columns).slice(0, preset === "5x5" ? 24 : rows * columns).map((rect, i) => ({ cameraId: `${group}-${i + 1}`, sourceId: `source-${i + 1}`, rect })),
  };
}

function frame(layout: MosaicWindow, capturedAtMs = 1_000, changed?: string, black?: string): MosaicCaptureFrame {
  const { width, height, revision, windowId, tiles } = layout;
  const luma = new Uint8Array(width * height);
  for (const tile of tiles) {
    if (tile.cameraId === black) continue;
    const region = pixelRect(tile.rect, width, height);
    for (let y = 1; y < region.height - 1; y++) {
      for (let x = 1; x < region.width - 1; x++) {
        luma[(region.y + y) * width + region.x + x] =
          changed === tile.cameraId && x > region.width * 0.2 && x < region.width * 0.52 &&
          y > region.height * 0.2 && y < region.height * 0.63 ? 210 : 92;
      }
    }
  }
  const tileSources = Object.fromEntries(tiles.map(({ cameraId, sourceId }) => [cameraId, sourceId]));
  return { width, height, luma, revision, windowId, capturedAtMs, content: "mosaic", tileSources };
}

test("applies per-window and per-organization limits, keeps camera IDs unique, and rejects overlapping crops", () => {
  const windows = [fixture("4x6", "one"), fixture("5x5", "two"), fixture("4x4", "three")];
  assert.equal(windows.reduce((sum, window) => sum + window.tiles.length, 0), 64);
  validateMosaicWindows(windows);
  assert.throws(() => validateMosaicWindows(windows, 24), /mosaic_camera_limit/);
  const repeated = fixture("2x2", "extra");
  repeated.tiles[0]!.cameraId = windows[0]!.tiles[0]!.cameraId;
  assert.throws(() => validateMosaicWindows([...windows, repeated]), /invalid_mosaic_tile/);
  repeated.tiles[0]!.cameraId = "new";
  repeated.tiles[0]!.rect = repeated.tiles[1]!.rect;
  assert.throws(() => validateMosaicWindows([repeated]), /invalid_mosaic_region/);
  const oversized = fixture("8x8");
  validateMosaicWindows([oversized]);
  assert.throws(() => validateMosaicWindows([oversized], 64, 32), /invalid_mosaic_window/);
  oversized.tiles.push({ cameraId: "extra", sourceId: "extra", rect: gridRects(8, 8).at(-1)! });
  assert.throws(() => validateMosaicWindows([oversized]), /invalid_mosaic_window/);
});

for (const preset of (Object.keys(mosaicPresets) as MosaicPreset[]).filter((value) => value !== "1x1")) {
  test(`suggests ${preset} only after corroborating separators`, () => {
    const layout = fixture(preset);
    assert.equal(suggestMosaicGrid(frame(layout)), preset);
    const uniform = new Uint8Array(layout.width * layout.height).fill(100);
    assert.equal(suggestMosaicGrid({ width: layout.width, height: layout.height, luma: uniform }), null);
    assert.equal(suggestMosaicGrid({ width: layout.width, height: layout.height, luma: uniform.fill(0) }), null);
  });
}

test("isolates motion and a black source to their own cameras", () => {
  const layout = fixture("2x2");
  const monitor = new MosaicFrameMonitor(layout);
  assert.ok(monitor.accept(frame(layout), 1_010).every((tile) => tile.status === "available"));
  const observed = monitor.accept(frame(layout, 2_000, "one-2", "one-3"), 2_010);
  assert.deepEqual(observed.filter((tile) => tile.changedPercent > 0).map(({ cameraId }) => cameraId), ["one-2"]);
  assert.deepEqual(observed.filter((tile) => tile.status === "black").map(({ cameraId }) => cameraId), ["one-3"]);
});

test("holds menu, wrong window, stale and replayed frames before analysis", () => {
  const layout = fixture("2x2");
  const monitor = new MosaicFrameMonitor(layout);
  const f = frame(layout, 1_000);
  for (const content of ["menu", "unavailable", "unverified"] as const) {
    assert.ok(new MosaicFrameMonitor(layout).accept({ ...f, content }, 1_001).every((tile) => tile.status === "unverified"));
  }
  assert.ok(monitor.accept({ ...f, windowId: "other" }, 1_001).every((tile) => tile.status === "unverified"));
  assert.ok(monitor.accept(f, 10_000).every((tile) => tile.status === "stale"));
  monitor.accept(f, 1_001);
  assert.ok(monitor.accept(f, 1_001).every((tile) => tile.status === "stale"));
});

test("requires explicit re-confirmation after changed layout or resolution, even if the original dimensions return", () => {
  const layout = fixture("2x2");
  const monitor = new MosaicFrameMonitor(layout);
  for (const next of [{ ...frame(layout), revision: "changed" }, frame(layout, 3_000)]) {
    assert.ok(monitor.accept(next, next.capturedAtMs).every((tile) => tile.status === "layout_changed"));
  }
  const resized = new MosaicFrameMonitor(layout);
  assert.ok(resized.accept({ ...frame(layout), width: layout.width + 1 }, 1_000).every((tile) => tile.status === "layout_changed"));
});

test("detects duplicate images per camera and ignores motion within a masked clock zone", () => {
  const layout = fixture("2x2");
  const masks = new Map([["one-2", [[{ x: 0.17, y: 0.17 }, { x: 0.55, y: 0.17 }, { x: 0.55, y: 0.66 }, { x: 0.17, y: 0.66 }]]]]);
  const monitor = new MosaicFrameMonitor(layout, masks, 30_000);
  monitor.accept(frame(layout, 1_000), 1_000);
  const masked = monitor.accept(frame(layout, 2_000, "one-2"), 2_000);
  assert.ok(masked.every((tile) => tile.status === "available" && tile.changedPercent === 0));
  for (let at = 6_000; at < 31_001; at += 4_000) monitor.accept(frame(layout, at, "one-2"), at);
  const observed = monitor.accept(frame(layout, 31_001, "one-2"), 31_001);
  assert.ok(observed.every((tile) => tile.status === "stale" && tile.changedPercent === 0));
});

test("restarts the baseline after capture loses coverage", () => {
  const layout = fixture("2x2");
  const monitor = new MosaicFrameMonitor(layout);
  monitor.accept(frame(layout), 1_000);
  assert.ok(monitor.accept(frame(layout, 3_000), 10_000).every(({ status }) => status === "stale"));
  const resumed = monitor.accept(frame(layout, 10_001, "one-2"), 10_001);
  assert.ok(resumed.every(({ status, changedPercent }) => status === "available" && changedPercent === 0));
});

test("adjacent crops stay inside their own cells at an odd resolution", () => {
  const layout = fixture("2x2", "odd", 641, 361);
  const [left, right, bottom] = layout.tiles.map(({ rect }) => pixelRect(rect, layout.width, layout.height));
  assert.ok(left!.x + left!.width <= right!.x);
  assert.ok(left!.y + left!.height <= bottom!.y);
  const monitor = new MosaicFrameMonitor(layout);
  monitor.accept(frame(layout), 1_000);
  assert.deepEqual(monitor.accept(frame(layout, 2_000, "odd-2"), 2_000).filter(({ changedPercent }) => changedPercent > 0)
    .map(({ cameraId }) => cameraId), ["odd-2"]);
});

test("refuses a changed source within the same window, revision, and resolution", () => {
  const layout = fixture("2x2");
  const monitor = new MosaicFrameMonitor(layout);
  const { tileSources, ...unattested } = frame(layout, 1_000);
  assert.ok(monitor.accept(unattested, 1_000).every(({ status }) => status === "unverified"));
  const swapped = { ...tileSources, "one-1": "source-2", "one-2": "source-1" };
  for (const samples of [monitor.accept({ ...frame(layout, 2_000), tileSources: swapped }, 2_000),
    monitor.accept(frame(layout, 3_000), 3_000)]) {
    assert.deepEqual(samples.filter(({ status }) => status === "layout_changed").map(({ cameraId }) => cameraId), ["one-1", "one-2"]);
    assert.ok(samples.slice(2).every(({ status }) => status === "available"));
  }
});


test("suggests a main camera spanning three stacked cameras from visible dividers", () => {
  const width = 720;
  const height = 480;
  const luma = new Uint8Array(width * height).fill(90);
  for (let y = 0; y < height; y++) luma[y * width + 480] = 0;
  for (const y of [160, 320]) luma.fill(0, y * width + 481, (y + 1) * width);
  const suggested = suggestMosaicTiles({ width, height, luma });
  assert.equal(suggested.length, 4);
  assert.deepEqual(suggested[0], { left: 0, top: 0, right: 2 / 3, bottom: 1 });
  assert.ok(suggested.slice(1).every(({ left, right }) => left === 2 / 3 && right === 1));
  assert.deepEqual(suggestMosaicTiles({ width, height, luma: new Uint8Array(width * height) }), []);
});

test("continues reading while encoding, bounds the backlog and revokes evidence delivery on close", async () => {
  const layout = fixture("2x2");
  const root = await mkdtemp(path.join(tmpdir(), "vip-monitoring-revoke-"));
  const renderer = new MosaicEvidenceRenderer({ ffmpeg: "unused", ffprobe: "unused" }, { root, restricted: true });
  let release!: () => void;
  const encoding = new Promise<void>((resolve) => { release = resolve; });
  let started = 0;
  let delivered = 0;
  const monitor = await MosaicMonitoringWindow.open({
    layout, storage: { root, restricted: true }, minimumMotionPercent: 2, renderer,
    decodeLuma: async (jpeg) => frame(layout, 1_000, jpeg[0] ? "one-2" : undefined).luma,
    async encodeSegment() {
      started++;
      await encoding;
      return Buffer.from("not a media file");
    },
    async onEvidence() { delivered++; },
  });
  try {
    for (let i = 0; i < 24; i++) {
      const source = frame(layout, 1_000 + i * MOSAIC_SAMPLE_MS);
      const result = await monitor.accept({ ...source, jpeg: Buffer.of(i % 2) }, source.capturedAtMs);
      assert.ok(result.every((sample) => sample.status === "available"));
    }
    assert.equal(started, 1, "only one encoder is active");
    assert.equal(monitor.state.skippedSegments, 1);
    const closing = monitor.close();
    await assert.rejects(monitor.accept({ ...frame(layout), jpeg: Buffer.of(1) }), /mosaic_monitoring_unavailable/);
    release();
    await closing;
    assert.equal(started, 1, "pending segments are discarded on consent revocation");
    assert.equal(delivered, 0);
    assert.equal(monitor.state.processingFailed, false);
  } finally {
    release();
    await monitor.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a missing capture interval splits the segment instead of fabricating coverage", async () => {
  const layout = fixture("2x2");
  const root = await mkdtemp(path.join(tmpdir(), "vip-monitoring-gap-"));
  const renderer = new MosaicEvidenceRenderer({ ffmpeg: "unused", ffprobe: "unused" }, { root, restricted: true });
  let encoded = 0;
  const monitor = await MosaicMonitoringWindow.open({
    layout, storage: { root, restricted: true }, minimumMotionPercent: 2, renderer,
    decodeLuma: async () => frame(layout, 1_000).luma,
    async encodeSegment() { encoded++; return Buffer.alloc(0); },
    async onEvidence() { throw new Error("unexpected evidence"); },
  });
  try {
    for (const stamp of [1_000, 1_500, 2_000, 3_250, 3_800, 4_360, 4_920, 5_490]) {
      const source = frame(layout, stamp);
      await monitor.accept({ ...source, jpeg: Buffer.of(1) }, stamp);
    }
    await monitor.drain();
    assert.equal(monitor.state.segmentsStarted, 2);
    assert.equal(monitor.state.segmentsCompleted, 0);
    assert.equal(monitor.state.segmentsDiscarded.gap, 1);
    assert.equal(encoded, 0);
  } finally {
    await monitor.close();
    await rm(root, { recursive: true, force: true });
  }
});

import { performance } from "node:perf_hooks";
import { MosaicFrameMonitor } from "../../agent/src/vip-mosaic/frames.js";
import { gridRects, type MosaicWindow } from "../../agent/src/vip-mosaic/layout.js";

const presets = {
  12: [{ rows: 3, columns: 4, width: 1920, height: 1080 }],
  24: [{ rows: 4, columns: 6, width: 3840, height: 2160 }],
  64: [
    { rows: 4, columns: 6, width: 3840, height: 2160 },
    { rows: 4, columns: 6, width: 3840, height: 2160 },
    { rows: 4, columns: 4, width: 1920, height: 1080 },
  ],
} as const;

const requested = process.argv[2] ?? "64";
if (requested !== "12" && requested !== "24" && requested !== "64") throw new Error("use 12, 24 or 64 cameras");
const groups = presets[requested].map(({ rows, columns, width, height }, group) => {
  const layout: MosaicWindow = {
    groupId: `group-${group}`, windowId: `window-${group}`, revision: "fixture-approved", width, height,
    tiles: gridRects(rows, columns).map((rect, i) => ({
      cameraId: `camera-${group}-${i}`, sourceId: `source-${i}`, rect,
    })),
  };
  const a = new Uint8Array(width * height).fill(90);
  const b = a.slice();
  for (let y = Math.floor(height * 0.04); y < height * 0.13; y++) {
    b.fill(215, y * width + Math.floor(width * 0.04), y * width + Math.floor(width * 0.10));
  }
  return {
    layout, monitor: new MosaicFrameMonitor(layout), a, b,
    tileSources: Object.fromEntries(layout.tiles.map(({ cameraId, sourceId }) => [cameraId, sourceId])),
  };
});

function processObservation(index: number) {
  const capturedAtMs = 1_000 + index * 250;
  for (const { layout, monitor, a, b, tileSources } of groups) {
    const rows = monitor.accept({
      width: layout.width, height: layout.height, windowId: layout.windowId, revision: layout.revision,
      luma: index % 2 ? a : b, content: "mosaic", tileSources, capturedAtMs,
    }, capturedAtMs);
    if (rows.some((row) => row.status !== "available")) throw new Error("benchmark_source_unexpected_state");
  }
}

for (let i = 0; i < 8; i++) processObservation(i);
const cpu = process.cpuUsage();
const samples: number[] = [];
for (let i = 8; i < 108; i++) {
  const start = performance.now();
  processObservation(i);
  samples.push(performance.now() - start);
}
const usedCpu = process.cpuUsage(cpu);
samples.sort((a, b) => a - b);
console.log(JSON.stringify({
  cameras: groups.reduce((size, item) => size + item.layout.tiles.length, 0),
  observations: samples.length, p50Ms: Number(samples[49]!.toFixed(2)), p95Ms: Number(samples[94]!.toFixed(2)),
  processCpuMs: Number(((usedCpu.user + usedCpu.system) / 1000).toFixed(2)),
  rssMiB: Number((process.memoryUsage().rss / 2 ** 20).toFixed(1)),
}, null, 2));

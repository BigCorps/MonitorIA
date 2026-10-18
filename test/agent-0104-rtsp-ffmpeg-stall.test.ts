import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, chmod } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CameraTimeline } from "../agent/src/v102/timeline";
import { enableV104RtspContinuity } from "../agent/src/v104/rtsp-continuity";

async function until(predicate: () => boolean, timeoutMs = 9_000) {
  const end = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 70));
  }
  assert.ok(predicate(), "Expected RTSP recovery never completed");
}

test("v104 per-camera decoder restarts when FFmpeg PID is alive but no frames arrive", {
  skip: process.platform === "win32" ? "POSIX fake FFmpeg shim; pure watchdog test runs on Windows" : false,
  timeout: 15_000,
}, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "monitoria-104-rtsp-stall-"));
  const oldRoot = process.env.MONITORIA_CONFIG_DIR;
  process.env.MONITORIA_CONFIG_DIR = path.join(dir, "agent-state");
  const counter = path.join(dir, "attempts.txt");
  const executable = path.join(dir, "fake-ffmpeg");
  const fake = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const url = args.find(x => x.startsWith('rtsp://')) || '';
const isHealthy = url.includes('/healthy');
const counterPath = ${JSON.stringify(counter)};
let attempt = 1;
if (!isHealthy) {
  try { attempt = Number(fs.readFileSync(counterPath, 'utf8')) + 1; } catch {}
  fs.writeFileSync(counterPath, String(attempt));
}
if (isHealthy || attempt > 1) {
  let n = 0;
  setInterval(() => {
    const frame = Buffer.alloc(160 * 90, (n++ % 2) ? 120 : 40);
    process.stdout.write(frame);
  }, 70);
} else {
  // A real RTSP stall: process stays alive forever but delivers no video.
  setInterval(() => {}, 1000);
}
`;
  await writeFile(executable, fake);
  await chmod(executable, 0o755);
  enableV104RtspContinuity();
  const logs: string[] = [];
  const failed = new CameraTimeline({
    cameraId: "11111111-1111-4111-8111-111111111111",
    cameraName: "QA stale",
    ffmpegPath: executable,
    rtspUrl: "rtsp://localhost/stalled",
    captureIntervalSeconds: 0.2,
    log: m => logs.push(m),
  });
  const healthy = new CameraTimeline({
    cameraId: "22222222-2222-4222-8222-222222222222",
    cameraName: "QA healthy",
    ffmpegPath: executable,
    rtspUrl: "rtsp://localhost/healthy",
    captureIntervalSeconds: 0.2,
    log: m => logs.push(m),
  });
  const staleGenerations: number[] = [];
  let interruptions = 0;
  let healthyFrames = 0;
  try {
    failed.subscribe(frame => staleGenerations.push(frame.generation ?? 0));
    failed.onInterrupted(() => { interruptions += 1; });
    healthy.subscribe(() => { healthyFrames += 1; });
    await Promise.all([failed.start(), healthy.start()]);
    await until(() => healthyFrames > 1);
    assert.deepEqual(staleGenerations, [], "stalled camera must not forge detections");
    assert.equal(failed.frameHealth().receivingFrames, false,
      "stalled FFmpeg PID must not be presented as healthy to Avisos");
    assert.equal(healthy.frameHealth().receivingFrames, true);
    const before = healthyFrames;
    // Invoke the same production timer decision with a virtual 80s age.
    // No need to spend 75 real seconds in CI.
    (failed as unknown as { checkFrameContinuity: (now: number) => void })
      .checkFrameContinuity(Date.now() + 80_000);
    await until(() => failed.reconnectCount() >= 1);
    assert.equal(interruptions, 1, "disconnect must immediately notify both detectors to close pending events");
    await until(() => staleGenerations.some(g => g >= 2));
    assert.equal(failed.frameHealth().receivingFrames, true);
    assert.ok(failed.frameHealth().lastFrameAt, "heartbeat must report fresh decoded video");
    assert.ok(healthyFrames > before, "one camera's RTSP recovery cannot stop another");
    assert.ok(logs.some(x => x.includes("sem quadros RTSP")));
    assert.ok(logs.some(x => x.includes("Reconectando")));
    assert.equal((await readFile(counter, "utf8")).trim(), "2");
  } finally {
    await Promise.allSettled([failed.stop(), healthy.stop()]);
    if (oldRoot === undefined) delete process.env.MONITORIA_CONFIG_DIR;
    else process.env.MONITORIA_CONFIG_DIR = oldRoot;
    await rm(dir, { recursive: true, force: true });
  }
});

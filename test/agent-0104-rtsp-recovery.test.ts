import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  enableV104RtspContinuity,
  isNewRtspGeneration,
  shouldRestartStalledRtsp,
  v104RtspContinuityEnabled,
} from "../agent/src/v104/rtsp-continuity";

test("frozen 1.0.3 defaults to no RTSP watchdog; v104 enables it explicitly", () => {
  assert.equal(v104RtspContinuityEnabled(), false);
  assert.equal(isNewRtspGeneration(1, 2), false);
  enableV104RtspContinuity();
  assert.equal(v104RtspContinuityEnabled(), true);
  assert.equal(isNewRtspGeneration(1, 2), true);
  assert.equal(isNewRtspGeneration(1, 1), false);
  assert.equal(isNewRtspGeneration(null, 1), false);
  assert.equal(isNewRtspGeneration(1, undefined), false);
});

test("decoder PID staying alive never resets stall detector without decoded frames", () => {
  const now = 1_800_000_000_000;
  const camera1 = { launchedAtMs: now, lastFrameAtMs: 0, captureIntervalSeconds: 1 };
  assert.equal(shouldRestartStalledRtsp({ ...camera1, nowMs: now + 20_000 }), false);
  assert.equal(shouldRestartStalledRtsp({ ...camera1, nowMs: now + 74_999 }), false);
  assert.equal(shouldRestartStalledRtsp({ ...camera1, nowMs: now + 75_000 }), true);
  const resumed = { ...camera1, lastFrameAtMs: now + 76_000 };
  assert.equal(shouldRestartStalledRtsp({ ...resumed, nowMs: now + 90_000 }), false);
  assert.equal(shouldRestartStalledRtsp({ ...resumed, nowMs: now + 136_000 }), true);
});

test("two camera health clocks are independent, including repeated reconnection", () => {
  const at = 1_800_000_000_000;
  const healthy = { launchedAtMs: at, lastFrameAtMs: at + 80_000, captureIntervalSeconds: 1 };
  const stalled = { launchedAtMs: at, lastFrameAtMs: at + 7_000, captureIntervalSeconds: 1 };
  assert.equal(shouldRestartStalledRtsp({ ...healthy, nowMs: at + 100_000 }), false);
  assert.equal(shouldRestartStalledRtsp({ ...stalled, nowMs: at + 100_000 }), true);
  // A new FFmpeg attempt still requires the FIRST decoded frame, even when
  // the previous process ran for minutes without producing video.
  assert.equal(shouldRestartStalledRtsp({
    launchedAtMs: at + 100_000, lastFrameAtMs: 0,
    captureIntervalSeconds: 1, nowMs: at + 169_000,
  }), false);
  assert.equal(shouldRestartStalledRtsp({
    launchedAtMs: at + 100_000, lastFrameAtMs: 0,
    captureIntervalSeconds: 1, nowMs: at + 175_000,
  }), true);
});

test("slow capture profiles receive proportional stall protection", () => {
  const at = 1_800_000_000_000;
  assert.equal(shouldRestartStalledRtsp({
    launchedAtMs: at, lastFrameAtMs: at + 5_000,
    captureIntervalSeconds: 45, nowMs: at + 165_000,
  }), false);
  assert.equal(shouldRestartStalledRtsp({
    launchedAtMs: at, lastFrameAtMs: at + 5_000,
    captureIntervalSeconds: 45, nowMs: at + 185_000,
  }), true);
  assert.equal(shouldRestartStalledRtsp({
    launchedAtMs: at, lastFrameAtMs: at + 5_000,
    captureIntervalSeconds: 60, nowMs: at + 185_000,
  }), true);
});

test("regression contract: v104 recovery is wired to FFmpeg, both detectors, and durable event closure", async () => {
  const timeline = await readFile(new URL("../agent/src/v102/timeline.ts", import.meta.url), "utf8");
  const normal = await readFile(new URL("../agent/src/event-monitor.ts", import.meta.url), "utf8");
  const structural = await readFile(new URL("../agent/src/v103/structural-monitor.ts", import.meta.url), "utf8");
  const v104 = await readFile(new URL("../agent/src/v104/service-runtime.ts", import.meta.url), "utf8");
  assert.match(v104, /enableV104RtspContinuity\(\)/);
  assert.match(timeline, /shouldRestartStalledRtsp\(/);
  assert.match(timeline, /this\.lastFrameAtMs = Date\.now\(\)/);
  assert.match(timeline, /this\.consecutiveFailures = 0/);
  assert.match(timeline, /generation: this\.generation/);
  assert.match(timeline, /clearInterval\(this\.rtspWatchdog\)/);
  assert.match(normal, /isNewRtspGeneration\(/);
  assert.match(normal, /void finalizeEvent\(unfinished, lastDecodedAt/);
  assert.match(structural, /isNewRtspGeneration\(/);
  assert.match(structural, /history = \[\]/);
  assert.match(structural, /void finalize\(unfinished, previous\?\.capturedAt/);
});

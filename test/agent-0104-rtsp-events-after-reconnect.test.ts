import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startCameraEventMonitor } from "../agent/src/event-monitor";
import { CameraTimeline, activeTimeline, type TimelineRawFrame } from "../agent/src/v102/timeline";
import { enableV104RtspContinuity } from "../agent/src/v104/rtsp-continuity";
import type { LocalMotionEvent, RemoteCamera } from "../agent/src/types";

const CAMERA = "f1c783e1-95f0-46ad-9f68-dfd693c60ddf";

async function until(predicate: () => boolean, maxMs = 3500) {
  const deadline = Date.now() + maxMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(predicate(), "Event was not enqueued after RTSP interruption");
}

test("regular motion produces new durable events both before and after a reconnect", async () => {
  enableV104RtspContinuity();
  const dir = await mkdtemp(path.join(os.tmpdir(), "monitoria-rtsp-events-"));
  // Mock ONLY the video input/output boundary. The actual event detection,
  // generation reset, finalization and enqueue callbacks run unmodified.
  const proto = CameraTimeline.prototype as any;
  const start = proto.start;
  const stop = proto.stop;
  const captureAt = proto.captureAt;
  let sequence = 0;
  proto.start = async function() {};
  proto.stop = async function() { this.stopped = true; };
  proto.captureAt = async function(at: string) {
    const target = path.join(dir, `frame-${++sequence}.jpg`);
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]), Buffer.alloc(1400, 0x35), Buffer.from([0xff, 0xd9]),
    ]);
    await writeFile(target, jpeg);
    return {
      path: target, byteSize: jpeg.length, width: 160, height: 90,
      capturedAt: at,
      timeline: {
        source: "rtsp_timeline", segmentId: "test-segment",
        segmentStartedAt: at, sourceTimestamp: at,
        offsetMs: 0, contentSha256: "0".repeat(64),
      },
    };
  };

  const camera: RemoteCamera = {
    id: CAMERA, name: "QA Reconexão", description: "", status: "online",
    plan: "standard", timezone: "America/Sao_Paulo",
    captureIntervalSeconds: 1, consolidationIntervalSeconds: 1,
    motionStartThreshold: 0.5, motionContinueThreshold: 0.25,
    eventCloseAfterSeconds: 20, motionAdaptiveEnabled: false,
    motionOverlayMask: "none", motionStartConsecutiveFrames: 1,
    motionEndConsecutiveFrames: 2, motionCooldownSeconds: 0,
    monitoringSchedule: { mode: "always" }, motionIgnorePolygons: [],
    monitoringGoals: [], monitoringEnabled: true,
    activeProfileId: "test-active", activeProfileVersion: 1,
    clipEnabled: false,
  };
  const events: LocalMotionEvent[] = [];
  const errors: string[] = [];
  let monitor: ReturnType<typeof startCameraEventMonitor> | undefined;
  try {
    monitor = startCameraEventMonitor({
      camera, ffmpegPath: "/fake", rtspUrl: "rtsp://localhost/fake",
      sessionId: "session-v104",
      enqueue: async e => { events.push(e); return true; },
      log: () => undefined,
      onFatalError: e => { errors.push(e.message); },
    });
    await until(() => Boolean(activeTimeline(CAMERA)));
    const timeline = activeTimeline(CAMERA)!;
    await until(() => (timeline as any).subscribers.size === 1);

    let now = Date.now();
    function frame(generation: number, motion: boolean) {
      const data = new Uint8Array(160 * 90).fill(66);
      if (motion) {
        for (let y = 28; y < 65; y++) {
          for (let x = 35; x < 70; x++) data[y * 160 + x] = 205;
        }
      }
      now += 1200;
      const event: TimelineRawFrame = {
        capturedAt: new Date(now).toISOString(), bytes: data, generation,
      };
      for (const callback of (timeline as any).subscribers as Set<(frame: TimelineRawFrame) => void>) {
        callback(event);
      }
    }
    function disconnect() {
      for (const callback of (timeline as any).interruptionSubscribers as Set<() => void>) callback();
    }

    frame(1, false);
    frame(1, false);
    frame(1, true); // first motion opens event
    disconnect();    // FFmpeg exits: close with the last decoded frame
    await until(() => events.length === 1);
    assert.equal(events[0]?.cameraId, CAMERA);
    assert.ok(events[0]?.frames.length, "first event must keep JPEG evidence");

    frame(2, false); // new FFmpeg generation resets old reference
    assert.equal(events.length, 1, "first fresh frame cannot fabricate an event");
    frame(2, true);
    disconnect();
    await until(() => events.length === 2);
    assert.equal(events[1]?.cameraId, CAMERA);
    assert.ok(events[1]?.frames.length, "reconnected motion must keep JPEG evidence");
    assert.notEqual(events[0]?.eventId, events[1]?.eventId);
    assert.equal(events[1]?.localMetrics.closeReason, "rtsp_disconnected");
    assert.deepEqual(errors, []);
  } finally {
    if (monitor) await monitor.stop().catch(() => undefined);
    proto.start = start;
    proto.stop = stop;
    proto.captureAt = captureAt;
    await rm(dir, { recursive: true, force: true });
  }
});

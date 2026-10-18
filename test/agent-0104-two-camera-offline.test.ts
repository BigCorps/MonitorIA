import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { PersistentEventQueue } from "../agent/src/queue";
import { requestAgentJsonV102 } from "../agent/src/v102/api";
import { setInstallationSigner } from "../agent/src/v104/signer-state";
import type { LocalMotionEvent } from "../agent/src/types";

const cameras = ["f7b47284-39bb-4d88-9873-433719040111", "f7b47284-39bb-4d88-9873-433719040222"];

function eventFor(cameraId: string, framePath: string): LocalMotionEvent {
  return {
    eventId: randomUUID(),
    cameraId,
    cameraName: cameraId,
    sessionId: null,
    startedAt: "2026-10-18T10:00:00.000Z",
    endedAt: "2026-10-18T10:00:10.000Z",
    localMetrics: {
      planCode: "standard",
      peakMotionPercent: 3.2,
      meanMotionPercent: 1.5,
      durationSeconds: 10,
      framesObserved: 15,
      closeReason: "motion_stopped",
    } as LocalMotionEvent["localMetrics"],
    frames: [{
      label: "start",
      frame: {
        path: framePath,
        capturedAt: "2026-10-18T10:00:00.000Z",
        width: 640,
        height: 360,
        byteSize: 134,
      },
    }],
  };
}

function hash(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

test("two cameras retain separate JPEG evidence across API outage, service restart and later ACK", async () => {
  const originalRoot = process.env.MONITORIA_CONFIG_DIR;
  const originalFetch = globalThis.fetch;
  const dir = await mkdtemp(path.join(os.tmpdir(), "monitoria-v104-two-cameras-"));
  try {
    process.env.MONITORIA_CONFIG_DIR = dir;
    setInstallationSigner(null);
    const queue = new PersistentEventQueue({ log: () => undefined });
    await queue.open();
    const expected = new Map<string, string>();
    for (const [i, cameraId] of cameras.entries()) {
      const source = path.join(dir, `camera-${i}.jpg`);
      const image = Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        Buffer.alloc(128 + i, i + 1),
        Buffer.from([0xff, 0xd9]),
      ]);
      await writeFile(source, image);
      const event = eventFor(cameraId, source);
      expected.set(cameraId, hash(image));
      assert.equal(await queue.enqueue(event), true);
    }
    const initial = await queue.stats();
    assert.equal(initial.pending, 2);
    assert.equal(initial.camerasPending, 2);

    globalThis.fetch = async () => { throw new Error("ECONNRESET: simulated offline API"); };
    await assert.rejects(
      requestAgentJsonV102("https://monitoria.cam", "dummy-token", "/api/agent/config"),
      /ECONNRESET/,
    );
    const offline = await queue.stats();
    assert.equal(offline.pending, 2, "failed API cannot clear persisted queue");
    assert.equal(offline.camerasPending, 2);

    // A fresh queue simulates the same durable data being opened after a reboot.
    const restarted = new PersistentEventQueue({ log: () => undefined });
    await restarted.open();
    const restored = await restarted.claimFair(2);
    assert.equal(restored.length, 2);
    assert.deepEqual(new Set(restored.map(entry => entry.event.cameraId)), new Set(cameras));
    for (const entry of restored) {
      assert.equal(entry.event.frames.length, 1);
      const copied = await readFile(entry.event.frames[0]!.frame.path);
      assert.equal(hash(copied), expected.get(entry.event.cameraId), "JPEG must remain byte-perfect");
    }
    assert.equal((await restarted.stats()).pending, 2);
    for (const entry of restored) {
      assert.equal(await restarted.complete(entry.id, entry.leaseToken), true);
    }
    assert.equal((await restarted.stats()).pending, 0, "only explicit ACK clears entries");
  } finally {
    setInstallationSigner(null);
    globalThis.fetch = originalFetch;
    if (originalRoot === undefined) delete process.env.MONITORIA_CONFIG_DIR;
    else process.env.MONITORIA_CONFIG_DIR = originalRoot;
    await rm(dir, { recursive: true, force: true });
  }
});

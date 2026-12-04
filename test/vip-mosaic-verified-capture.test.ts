import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { createVerifiedMosaicCapture, type MosaicCapturePacket } from "../agent/src/vip-mosaic/verified-capture";
import { createMosaicLocalCapture, encodeMosaicBgraJpeg, encodeMosaicSetupJpeg } from "../tools/vip-mosaic-simulator/local-capture.mjs";

function record(magic: string, sequence = 0) {
  const hasImage = magic === "MVP3" || sequence > 0;
  const packet = Buffer.alloc(12 + (magic === "MVP3" ? 12 : 0) + (hasImage ? 4 : 0));
  packet.write(magic, 0, "ascii");
  if (hasImage) {
    packet.writeUInt32LE(1, 4);
    packet.writeUInt32LE(1, 8);
  }
  if (magic === "MVP3") {
    packet.writeUInt32LE(sequence, 12);
    packet.writeBigUInt64LE(BigInt(Date.now()), 16);
  }
  return packet;
}

test("monitor receives only fresh capture records and reattaches under new consent after reset", async () => {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const stderr = new PassThrough();
  const process = Object.assign(new EventEmitter(), { stdout, stdin, stderr, kill: () => {} });
  let nativeRevokedThrough = 0;
  stdin.on("data", (request: Buffer) => {
    const sequence = request.readUInt32LE(4);
    if (sequence <= nativeRevokedThrough) request.writeUInt32LE(0, 4);
    stderr.write(request);
  });
  const launch = (() => {
    queueMicrotask(() => process.emit("spawn"));
    return process;
  }) as unknown as typeof spawn;
  const capture = createMosaicLocalCapture(path.resolve("preview.exe"), { NODE_ENV: "test" }, launch);
  const received: MosaicCapturePacket[] = [];
  let revocations = 0;
  let interrupts = 0;
  const receiver = {
    offer(packet: MosaicCapturePacket) { received.push(packet); },
    revoke() { revocations++; },
    interrupt() { interrupts++; },
  };

  try {
    await capture.start({ writeHead(status) {
      assert.equal(status, 202);
      return { end() {} };
    } });
    const initialGeneration = capture.state().generation;
    stderr.write(Buffer.alloc(8)); // Independent control channel ready.
    stdout.write(record("MVP1")); // Initial native reset.
    stdout.write(record("MVP1", 1));
    await setImmediate();
    assert.equal(capture.state().ready, true);
    assert.equal(capture.attach(capture.state().generation, receiver), false);

    stdout.write(record("MVP3", 1));
    await setImmediate();
    const generation = capture.state().generation;
    assert.notEqual(generation, initialGeneration);
    assert.equal(capture.attach(initialGeneration, receiver), false);
    assert.equal(capture.attach(generation, receiver), true);

    const displayed = async () => {
      let sequence: string | undefined;
      await capture.preview({ writeHead(status, headers) {
        assert.equal(status, 200);
        sequence = headers?.["X-MonitorIA-Capture-Sequence"];
        return { end() {} };
      } });
      return Number(sequence);
    };
    const firstDisplayed = await displayed();
    stdout.write(record("MVP3", 2));
    await setImmediate();
    assert.deepEqual(received.map(({ sequence }) => sequence), [2]);
    const signal = AbortSignal.timeout(1_000);
    assert.equal(await received[0]?.authorize?.(2, signal), true);
    assert.equal((await capture.authorizedSnapshot(signal))?.identity?.sequence, 2);
    assert.equal(await displayed(), 2);
    assert.equal((await capture.reference(generation, firstDisplayed))?.identity?.sequence, 1);
    nativeRevokedThrough = 2;
    stdout.write(record("MVP4")); // Temporary interruption of the same authorized window.
    await setImmediate();
    assert.equal(capture.state().ready, false);
    assert.equal(capture.state().generation, generation);
    assert.equal(interrupts, 1);
    assert.equal(await capture.authorizedSnapshot(signal), null);
    assert.equal(await capture.reference(generation, firstDisplayed), null);
    assert.equal(revocations, 0);
    assert.equal(await received[0]?.authorize?.(2, signal), false);
    stdout.write(record("MVP3", 3));
    await setImmediate();
    assert.equal(capture.state().ready, true);
    assert.deepEqual(received.map(({ sequence }) => sequence), [2, 3]);

    nativeRevokedThrough = 3;
    assert.equal(await received[1]?.authorize?.(3, signal), false);
    stdout.write(record("MVP1"));
    await setImmediate();
    assert.equal(revocations, 1);
    assert.equal(capture.state().ready, false);

    stdout.write(record("MVP3", 4));
    await setImmediate();
    assert.equal(capture.attach(generation, receiver), false);
    assert.equal(capture.attach(capture.state().generation, receiver), true);
    stdout.write(record("MVP3", 4)); // Replayed packet closes the stream.
    await setImmediate();
    assert.equal(revocations, 2);
    assert.deepEqual(received.map(({ sequence }) => sequence), [2, 3]);
    stdout.write(record("MVP3", 5)); // Bytes from the stopped child must not refill preview.
    await setImmediate();
    assert.equal(capture.state().ready, false);
  } finally {
    capture.stop();
  }
});

test("revoking consent cancels in-flight identity verification before pixels can reach monitoring", async () => {
  const now = Date.now();
  let closeCount = 0;
  let signal: AbortSignal | undefined;
  const capture = createVerifiedMosaicCapture({
    generation: 1,
    clock: () => now,
    layout: { windowId: "window", groupId: "group", revision: "approved", width: 1, height: 1, tiles: [] },
    monitor: {
      async accept() { assert.fail("revoked frame reached monitoring"); },
      async close() { closeCount++; },
    },
    identify: async (_reference, pendingSignal) => {
      signal = pendingSignal;
      return new Promise(() => {}); // Simulates a blocked identity adapter.
    },
    async encode() { assert.fail("revoked frame reached encoder"); },
  });

  capture.offer({ generation: 1, sequence: 1, capturedAtMs: now, width: 1, height: 1, data: Buffer.alloc(4) });
  assert.equal(signal?.aborted, false);
  await capture.revoke();
  assert.equal(signal?.aborted, true);
  assert.equal(closeCount, 1);
  assert.equal(capture.state().revoked, true);
  assert.deepEqual(await capture.drain(), []);
});

test("a frame revoked during encoding never reaches monitoring", async () => {
  const now = Date.now();
  let authorized = true;
  let closed = 0;
  const capture = createVerifiedMosaicCapture({
    generation: 1,
    clock: () => now,
    layout: { windowId: "window", groupId: "group", revision: "approved", width: 1, height: 1,
      tiles: [{ cameraId: "camera", sourceId: "source", rect: { left: 0, top: 0, right: 1, bottom: 1 } }] },
    monitor: {
      async accept() { assert.fail("revoked frame reached monitoring"); },
      async close() { closed++; },
    },
    async identify(reference) { return { ...reference, content: "mosaic", tileSources: { camera: "source" } }; },
    async encode() { authorized = false; return Buffer.from("test jpeg"); },
  });
  capture.offer({ generation: 1, sequence: 1, capturedAtMs: now, width: 1, height: 1,
    data: Buffer.alloc(4), async authorize() { return authorized; } });
  assert.deepEqual(await capture.drain(), []);
  assert.equal(closed, 1);
  assert.equal(capture.state().revoked, true);
});

test("setup previews keep the native pixel grid when the default JPEG exceeds the upload limit", async () => {
  const width = 960, height = 540;
  const frame = { width, height, data: randomBytes(width * height * 4) };
  assert.ok((await encodeMosaicBgraJpeg(frame)).length > 256 * 1024);
  const compressed = await encodeMosaicSetupJpeg(frame);
  assert.ok(compressed.length <= 256 * 1024);
  const dimensions = await sharp(compressed).metadata();
  assert.deepEqual([dimensions.width, dimensions.height], [width, height]);
});

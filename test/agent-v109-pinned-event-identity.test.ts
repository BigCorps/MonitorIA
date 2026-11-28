import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CircularClipBuffer } from "../agent/src/clip-buffer.js";
import { installV103EarlyEvidencePinning } from "../agent/src/v103/early-evidence-pinning.js";
import { discardIncompletePreservedClipV109 } from "../agent/src/v103/clip-integrity.js";

test("recupera segmentos protegidos pelo ID local mesmo quando o ring já foi podado e o servidor usa outro ID", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-v109-pin-"));
  const agentEventId = "11111111-1111-4111-8111-111111111111";
  const eventId = "22222222-2222-4222-8222-222222222222";
  const startedAt = Date.parse("2026-11-27T15:00:00.000Z");
  const localDir = path.join(root, agentEventId + ".pinning");
  try {
    await mkdir(localDir);
    const file = `${startedAt}-000000.ts`;
    await writeFile(path.join(localDir, file), Buffer.alloc(16, 1));
    await writeFile(path.join(localDir, "manifest.json"), JSON.stringify({
      version: 1,
      eventId: agentEventId,
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date(startedAt + 3000).toISOString(),
      updatedAt: new Date(startedAt + 3000).toISOString(),
      lastPinnedAt: new Date(startedAt + 3000).toISOString(),
      segments: [{ file, name: file, bytes: 16, startedAt, modifiedAt: startedAt + 3000 }],
    }));
    let ringCalls = 0;
    let pinnedCalls = 0;
    const expected = { path: path.join(root, "clip.mp4") };
    let expectedSources = [path.join(localDir, file)];
    let live: { path: string; name: string; bytes: number; startedAt: number; modifiedAt: number }[] = [];
    const ring = path.join(root, "ring");
    await mkdir(ring);
    const timeline = {
      directory: ring,
      segments: async () => live,
      evidenceRoot: root,
      options: { log: () => undefined },
      preservedClip: async () => null,
      buildClip: async () => {
        ringCalls++;
        throw new Error("A timeline local não possui segmentos para este acontecimento.");
      },
      buildClipFromSegments: async (request: { eventId: string }, segments: { path: string }[]) => {
        pinnedCalls++;
        assert.equal(request.eventId, eventId, "preserva identidade do pedido no servidor");
        assert.deepEqual(segments.map(s => s.path), expectedSources);
        return expected;
      },
    };
    installV103EarlyEvidencePinning();
    const buffer = Object.assign(Object.create(CircularClipBuffer.prototype), { timeline }) as CircularClipBuffer;
    const request = {
      requestId: "test-v109",
      agentEventId,
      eventId,
      clipStartsAt: new Date(startedAt).toISOString(),
      clipEndsAt: new Date(startedAt + 3000).toISOString(),
      durationSeconds: 3,
    } as Parameters<CircularClipBuffer["buildClip"]>[0];
    assert.equal(await buffer.buildClip(request), expected);
    assert.equal(pinnedCalls, 1);
    assert.equal(ringCalls, 0);
    // O ring ainda pode completar uma cópia antiga/truncada; o último TS aberto não entra.
    live = [0, 1, 2].map(index => {
      const name = `${startedAt}-${String(index).padStart(6, "0")}.ts`;
      return { name, path: path.join(ring, name), bytes: 32,
        startedAt: startedAt + index * 3000, modifiedAt: startedAt + (index + 1) * 3000 };
    });
    for (const segment of live) await writeFile(segment.path, Buffer.alloc(segment.bytes, 2));
    expectedSources = [live[0]!.path, live[1]!.path];
    assert.equal(await buffer.buildClip({ ...request, clipEndsAt: new Date(startedAt + 6000).toISOString(), durationSeconds: 6 }), expected);
    assert.equal(pinnedCalls, 2);
    assert.equal(ringCalls, 0);
    // Sem manifesto local, o caminho original continua disponível.
    await rm(localDir, { recursive: true, force: true });
    await assert.rejects(() => buffer.buildClip(request), /timeline local/);
    assert.equal(ringCalls, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejeitar MP4 incompleto não remove segmentos nem vídeos de outros acontecimentos", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-v109-discard-"));
  try {
    const clip = path.join(root, "event.mp4");
    const other = path.join(root, "other.mp4");
    const pin = path.join(root, "event.pinning");
    const sources = path.join(root, "event.sources");
    await mkdir(pin); await mkdir(sources);
    for (const file of [clip, clip + ".json", other, path.join(pin, "a.ts"), path.join(sources, "b.ts")]) {
      await writeFile(file, "evidence");
    }
    await discardIncompletePreservedClipV109(clip);
    await assert.rejects(readFile(clip), { code: "ENOENT" });
    await assert.rejects(readFile(clip + ".json"), { code: "ENOENT" });
    for (const file of [other, path.join(pin, "a.ts"), path.join(sources, "b.ts")]) {
      assert.equal(await readFile(file, "utf8"), "evidence");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CircularClipBuffer } from "../agent/src/clip-buffer.js";
import { installV103EarlyEvidencePinning } from "../agent/src/v103/early-evidence-pinning.js";

test("recupera segmentos protegidos pelo ID local mesmo quando o ring já foi podado e o servidor usa outro ID", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-v109-pin-"));
  const agentEventId = "11111111-1111-4111-8111-111111111111";
  const eventId = "22222222-2222-4222-8222-222222222222";
  const startedAt = Date.parse("2026-11-27T15:00:00.000Z");
  const localDir = path.join(root, agentEventId + ".pinning");
  try {
    await mkdir(localDir);
    const file = "segment.ts";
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
    const timeline = {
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
        assert.deepEqual(segments.map(s => s.path), [path.join(localDir, file)]);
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
    // Sem manifesto local, o caminho original continua disponível.
    await rm(localDir, { recursive: true, force: true });
    await assert.rejects(() => buffer.buildClip(request), /timeline local/);
    assert.equal(ringCalls, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

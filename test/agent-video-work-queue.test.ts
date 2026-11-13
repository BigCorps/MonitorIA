import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { VideoWorkLimiter, withVideoWorkSlot } from "../agent/src/v102/video-work-limiter.js";

test("fila de vídeo mantém um único worker e respeita ordem FIFO", async () => {
  const queue = new VideoWorkLimiter(() => 1);
  const order: string[] = [];
  const first = await queue.acquire();
  const secondPending = queue.acquire().then(release => {
    order.push("second");
    return release;
  });
  const thirdPending = queue.acquire().then(release => {
    order.push("third");
    return release;
  });

  assert.equal(queue.activeCount, 1);
  assert.equal(queue.pendingCount, 2);
  first();

  const second = await secondPending;
  assert.deepEqual(order, ["second"]);
  assert.equal(queue.activeCount, 1);
  assert.equal(queue.pendingCount, 1);

  second();
  const third = await thirdPending;
  assert.deepEqual(order, ["second", "third"]);
  assert.equal(queue.activeCount, 1);
  third();

  assert.equal(queue.activeCount, 0);
  assert.equal(queue.pendingCount, 0);
});

test("liberação transfere permissão sem janela para ultrapassar o limite", async () => {
  const queue = new VideoWorkLimiter(() => 2);
  const first = await queue.acquire();
  const second = await queue.acquire();
  const thirdPending = queue.acquire();

  first(); // Directly transfers the first permit to the third task.
  const fourthPending = queue.acquire();
  assert.equal(queue.activeCount, 2);
  assert.equal(queue.pendingCount, 1);

  const third = await thirdPending;
  second();
  const fourth = await fourthPending;
  assert.equal(queue.activeCount, 2);

  third();
  fourth();
  first(); // repeated release is harmless
  assert.equal(queue.activeCount, 0);
  assert.equal(queue.pendingCount, 0);
});

test("falha no processamento libera slot para próximo vídeo", async () => {
  const queue = new VideoWorkLimiter(() => 1);
  await assert.rejects(
    withVideoWorkSlot(queue, async () => {
      throw new Error("codec_failed");
    }),
    /codec_failed/,
  );
  assert.equal(queue.activeCount, 0);

  const value = await withVideoWorkSlot(queue, async () => "ok");
  assert.equal(value, "ok");
  assert.equal(queue.activeCount, 0);
});

test("todos os caminhos de build do Agent usam o limitador compartilhado", async () => {
  const [timeline, early, runtime] = await Promise.all([
    readFile(new URL("../agent/src/v102/timeline.ts", import.meta.url), "utf8"),
    readFile(new URL("../agent/src/v103/early-evidence-pinning.ts", import.meta.url), "utf8"),
    readFile(new URL("../agent/src/v102/service-runtime.ts", import.meta.url), "utf8"),
  ]);

  assert.match(timeline, /new VideoWorkLimiter\(evidenceConcurrency\)/);
  assert.match(timeline, /return withEvidenceWorker\(\(\) => this\.buildClipFromSegments\(request, selected\)\)/);
  assert.match(timeline, /const releaseWorker = await acquireEvidenceWorker\(\)/);
  assert.match(timeline, /const acquisition=acquireEvidenceWorker\(\)/);
  assert.match(early, /return withEvidenceWorker\(\(\) => builder\.call\(/);
  assert.match(runtime, /Math\.min\(concurrencyFromResources\("MONITORIA_CLIP_CONCURRENCY", 4, 4\), videoWorkCapacity\(\)\)/);
});

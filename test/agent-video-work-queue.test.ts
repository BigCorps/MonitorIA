import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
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
  assert.match(timeline, /withEvidenceWorker\(\(\) => this\.buildClipFromSegments\(request, selected\), signal\)/);
  assert.match(timeline, /releaseWorker = await acquireEvidenceWorker\(this\.videoStop\.signal\)/);
  assert.match(timeline, /const release = await acquireEvidenceWorker\(signal\)/);
  assert.match(early, /withEvidenceWorker\(\(\) => builder\.call\(/);
  assert.match(runtime, /Math\.min\(concurrencyFromResources\("MONITORIA_CLIP_CONCURRENCY", 4, 4\), videoWorkCapacity\(\)\)/);
  assert.match(runtime, /this\.__v102ClipTickBusy = true;/);
  assert.match(runtime, /this\.__v102ClipTickBusy = false;/);
});


const hasFfmpeg = spawnSync("ffmpeg", ["-version"], {
  stdio: "ignore", timeout: 5_000,
}).status === 0;

test("processos FFmpeg reais seguem fila de uma conversão por vez", {
  skip: !hasFfmpeg && "ffmpeg não instalado",
  timeout: 25_000,
}, async () => {
  // Synthetic local input only. No RTSP, real-camera data, network or Agent.
  const dir = await mkdtemp(path.join(os.tmpdir(), "monitoria-video-queue-"));
  const limiter = new VideoWorkLimiter(() => 1);
  let executing = 0;
  let maximum = 0;
  const sequence: number[] = [];

  async function encode(index: number) {
    return withVideoWorkSlot(limiter, async () => {
      executing += 1;
      maximum = Math.max(maximum, executing);
      sequence.push(index);
      try {
        const output = path.join(dir, "synthetic-" + index + ".mp4");
        await new Promise<void>((resolve, reject) => {
          const child = spawn("ffmpeg", [
            "-nostdin", "-hide_banner", "-loglevel", "error",
            "-re", "-f", "lavfi",
            "-i", "testsrc2=size=160x90:rate=10:duration=1",
            "-map", "0:v:0", "-an",
            "-c:v", "mpeg4", "-threads", "1",
            "-y", output,
          ], { stdio: "ignore" });
          child.once("error", reject);
          child.once("close", (code) => {
            if (code === 0) resolve();
            else reject(new Error("synthetic_ffmpeg_exit_" + code));
          });
        });
        assert.ok((await stat(output)).size > 1000);
      } finally {
        executing -= 1;
      }
    });
  }

  try {
    await Promise.all([encode(1), encode(2), encode(3)]);
    assert.deepEqual(sequence, [1, 2, 3]);
    assert.equal(maximum, 1);
    assert.equal(limiter.pendingCount, 0);
    assert.equal(limiter.activeCount, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

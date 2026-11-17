import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { uploadClipToSignedUrl } from "../agent/src/api.js";
import { canUsePinnedEvidenceOnDemandV103, restorePinnedProtection } from "../agent/src/v103/early-evidence-pinning.js";
import { CameraTimeline } from "../agent/src/v102/timeline.js";
import { discardIncompleteTransientClipV103 } from "../agent/src/v103/clip-integrity.js";

test("upload assinado cancelado não abre arquivo nem inicia rede", async () => {
  const abort = new AbortController();
  abort.abort(new Error("clip_worker_deadline"));
  await assert.rejects(
    uploadClipToSignedUrl("https://example.invalid/upload", "/nonexistent-monitoria-evidence", abort.signal),
    /clip_worker_deadline/,
  );
});

test("worker de clipes propaga deadline sem soltar slot durante FFmpeg", async () => {
  const [runtime, timeline, api] = await Promise.all([
    readFile(new URL("../agent/src/v102/service-runtime.ts", import.meta.url), "utf8"),
    readFile(new URL("../agent/src/v102/timeline.ts", import.meta.url), "utf8"),
    readFile(new URL("../agent/src/api.ts", import.meta.url), "utf8"),
  ]);
  assert.match(runtime, /CLIP_WORKER_DEADLINE_MS = 12 \* 60_000/);
  assert.match(runtime, /const controller = new AbortController\(\)/);
  assert.match(runtime, /controller\.abort\(new Error\("clip_worker_deadline"\)\)/);
  assert.match(runtime, /buffer\.buildClip\(\{ \.\.\.request, signal \}\)/);
  assert.match(runtime, /uploadClipToSignedUrl\(request\.signedUrl, built\.path, signal\)/);
  assert.match(runtime, /workers\.delete\(task\)/);
  assert.match(runtime, /\.finally\(\(\) => \{/);
  assert.match(timeline, /await runFfmpeg|runFfmpeg\(/);
  assert.match(api, /signal\s*\? AbortSignal/);
  assert.match(api, /AbortSignal\.any\(\[signal, controller\.signal\]\)/);
});

test("falha de polling é observável sem registrar segredo nem dados do request", async () => {
  const runtime = await readFile(new URL("../agent/src/v102/service-runtime.ts", import.meta.url), "utf8");
  assert.match(runtime, /Consulta da fila de clipes falhou:/);
  assert.match(runtime, /__v102ClipPollLastWarn/);
  assert.match(runtime, /\.replace\(\/\[\^a-z0-9_-\]\/gi, ""\)/);
  assert.match(runtime, /Worker de clipe ocupado:/);
  assert.match(runtime, /__v102ClipWorkerStarted/);
  assert.match(runtime, /\bphase = "upload_clip"/);
});

test("liberação das fontes permanece posterior ao ack de upload e não apaga pinning pendente", async () => {
  const runtime = await readFile(new URL("../agent/src/v102/service-runtime.ts", import.meta.url), "utf8");
  const ack = runtime.indexOf('status: "ready",');
  const cleanup = runtime.indexOf("void buffer.removePreservedClip(");
  assert.ok(ack > 0 && cleanup > ack);
  const catchBlock = runtime.slice(cleanup, runtime.indexOf("async function tickClipsV102"));
  assert.match(catchBlock, /status: "failed"/);
  assert.doesNotMatch(catchBlock, /rm\(.*\.pinning/);
  assert.match(runtime, /const tempPrefix = path\.resolve\(os\.tmpdir\(\), "MonitorIA", "clips"\) \+ path\.sep/);
});

test("modo de vídeo tardio só aceita fontes completas, contínuas e já fixadas", () => {
  const start = Date.parse("2026-01-01T12:00:00.000Z");
  const spans = Array.from({ length: 5 }, (_, index) => ({
    startedAt: start + index * 3_000,
    modifiedAt: start + (index + 1) * 3_000,
  }));
  assert.equal(canUsePinnedEvidenceOnDemandV103(spans, start, start + 15_000), true);
  assert.equal(canUsePinnedEvidenceOnDemandV103(spans.slice(0, 2), start, start + 15_000), false);
  assert.equal(canUsePinnedEvidenceOnDemandV103(spans.slice(2), start, start + 15_000), false);
  assert.equal(canUsePinnedEvidenceOnDemandV103([
    spans[0]!, spans[1]!, { startedAt: start + 12_000, modifiedAt: start + 15_000 },
  ], start, start + 15_000), false);
  assert.equal(canUsePinnedEvidenceOnDemandV103(spans, start + 15_000, start), false);
  assert.equal(canUsePinnedEvidenceOnDemandV103([], start, start + 15_000), false);
});

test("lazy pinning é opcional, preserva fallback e verifica cada fonte antes de adiar codificação", async () => {
  const early = await readFile(new URL("../agent/src/v103/early-evidence-pinning.ts", import.meta.url), "utf8");
  assert.match(early, /MONITORIA_LAZY_PINNED_EVIDENCE === "true"/);
  assert.match(early, /canUsePinnedEvidenceOnDemandV103\(/);
  assert.match(early, /copiesExist\.every\(Boolean\)/);
  assert.match(early, /return originalPreserveEventClip\.call\(/);
  assert.match(early, /Fontes de vídeo fixadas; codificação adiada/);
});

test("falha de integridade não apaga MP4 preservado, manifest nem fontes .pinning", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-integrity-evidence-"));
  try {
    const camera = path.join(root, "event-video-evidence", "camera");
    const pin = path.join(camera, "local-event.pinning");
    await mkdir(pin, { recursive: true });
    const manifest = path.join(pin, "manifest.json");
    const source = path.join(pin, "source.ts");
    const preserved = path.join(camera, "local-event.mp4");
    await writeFile(manifest, '{"eventId":"local-event"}');
    await writeFile(source, "synthetic ts source");
    await writeFile(preserved, "incomplete synthetic mp4");

    assert.equal(await discardIncompleteTransientClipV103(preserved), false);
    await access(manifest);
    await access(source);
    await access(preserved);

    const tempRoot = path.join(os.tmpdir(), "MonitorIA", "clips");
    await mkdir(tempRoot, { recursive: true });
    const temporary = await mkdtemp(path.join(tempRoot, "clip-integrity-test-"));
    const builtPath = path.join(temporary, "clip.mp4");
    await writeFile(builtPath, "synthetic output");
    assert.equal(await discardIncompleteTransientClipV103(builtPath), true);
    await assert.rejects(access(temporary));
    await access(manifest);
    await access(source);
    await access(preserved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("invalid saved MP4 never invokes ACK cleanup, and old pinning is never TTL-deleted on restart", async () => {
  const integrity = await readFile(new URL("../agent/src/v103/clip-integrity.ts", import.meta.url), "utf8");
  const pinning = await readFile(new URL("../agent/src/v103/early-evidence-pinning.ts", import.meta.url), "utf8");
  const invalid = integrity.slice(integrity.indexOf("if (!assessment.accepted)"));
  assert.match(invalid, /Keep all evidence available/);
  assert.doesNotMatch(invalid, /await originalRemovePreservedClip.call/);
  assert.match(integrity, /discardIncompleteTransientClipV103\(built.path\)/);
  assert.doesNotMatch(pinning, /STALE_DELETE_MS/);
  assert.match(pinning, /A local event ACK is not a cloud clip ACK/);
});

test("restore de boot mantém em disco .pinning de dois dias sem ACK de clipe", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-pinning-stale-"));
  try {
    const pin = path.join(root, "local-event.pinning");
    await mkdir(pin, { recursive: true });
    const manifest = path.join(pin, "manifest.json");
    const source = path.join(pin, "old-segment.ts");
    const old = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString();
    await writeFile(manifest, JSON.stringify({
      version: 1,
      eventId: "local-event",
      updatedAt: old,
      segments: [{
        file: "old-segment.ts",
        name: "old-segment.ts",
        startedAt: Date.now() - 2 * 24 * 60 * 60_000,
        modifiedAt: Date.now() - 2 * 24 * 60 * 60_000 + 3000,
      }],
    }));
    await writeFile(source, "preserved synthetic evidence");
    const timeline = new CameraTimeline({
      cameraId: "synthetic", cameraName: "synthetic",
      ffmpegPath: "unused", rtspUrl: "",
      captureIntervalSeconds: 5, log: () => undefined,
    });
    (timeline as any).evidenceRoot = root;
    await restorePinnedProtection(timeline);
    await access(manifest);
    await access(source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

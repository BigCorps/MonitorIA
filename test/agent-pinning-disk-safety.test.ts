import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  closedPinningSourcesV103,
  mayCopyPinnedSegmentV103,
  pinnedSpaceReserveV103,
  persistClosedPinnedSegmentV103,
} from "../agent/src/v103/pinning-storage-safety.js";

const GIB = 1024 ** 3;

test("reserva de disco deixa margem operacional na VM compartilhada", () => {
  assert.equal(pinnedSpaceReserveV103(10 * GIB), 2 * GIB);
  assert.equal(pinnedSpaceReserveV103(97 * GIB), 97 * GIB * 0.2);
  assert.equal(pinnedSpaceReserveV103(200 * GIB), 20 * GIB);
  assert.throws(() => pinnedSpaceReserveV103(0), /unavailable/);

  assert.equal(mayCopyPinnedSegmentV103({
    filesystemTotalBytes: 97 * GIB,
    filesystemAvailableBytes: 28 * GIB,
    segmentBytes: 200 * 1024 ** 2,
  }), true);
  assert.equal(mayCopyPinnedSegmentV103({
    filesystemTotalBytes: 97 * GIB,
    filesystemAvailableBytes: 19.5 * GIB,
    segmentBytes: 200 * 1024 ** 2,
  }), false);
  assert.equal(mayCopyPinnedSegmentV103({
    filesystemTotalBytes: 97 * GIB,
    filesystemAvailableBytes: 20 * GIB,
    segmentBytes: Number.NaN,
  }), false);
});

test("pinning ignora TS ativo até aparecer o próximo segmento fechado", () => {
  const started = 1730000000000;
  const run = "1730000000000";
  const seg = (index: number) => ({
    name: `${run}-${String(index).padStart(6, "0")}.ts`,
    path: `/synthetic/${run}-${String(index).padStart(6, "0")}.ts`,
    bytes: 65536,
    startedAt: started + index * 6000,
    modifiedAt: started + (index + 1) * 6000,
  });
  const a = seg(0);
  const b = seg(1);
  assert.deepEqual(closedPinningSourcesV103([a], [a.name]), []);
  assert.deepEqual(closedPinningSourcesV103([a,b], [a.name,b.name]).map(x=>x.name), [a.name]);
  assert.deepEqual(closedPinningSourcesV103([a,b], [a.name,b.name,`${run}-000002.ts`]).map(x=>x.name), [a.name,b.name]);
  const legacy = { ...a, name: "source.ts" };
  assert.deepEqual(closedPinningSourcesV103([legacy], [legacy.name]), [legacy]);
});

test("pressão de disco não pode apagar .pinning sem opt-in explícito", async () => {
  const [budget, early] = await Promise.all([
    readFile(new URL("../agent/src/v102/disk-budget.ts", import.meta.url), "utf8"),
    readFile(new URL("../agent/src/v103/early-evidence-pinning.ts", import.meta.url), "utf8"),
  ]);
  const emergency = budget.slice(budget.indexOf("async releaseForEventPressure()"));
  assert.match(emergency, /MONITORIA_ALLOW_PINNING_EVICTION_ON_ENOSPC === "true"/);
  assert.match(emergency, /true,\s*true/);
  assert.match(emergency, /true,\s*false/);
  assert.match(early, /MONITORIA_PINNING_DISK_GUARD === "true"/);
  assert.match(early, /requirePinnedWriteReserveV103\(session\.directory, segment\.bytes\)/);
  assert.match(early, /closedPinningSourcesV103\(segments, currentFileNames\)/);
  assert.match(early, /pinning_disk_reserve_exhausted/);
});

test("links físicos entre acontecimentos conservam TS após poda do ring e de outro pin", {
  skip: process.platform === "win32",
}, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-hardlink-pinning-"));
  try {
    const ring = path.join(root, "ring");
    const a = path.join(root, "a.pinning");
    const b = path.join(root, "b.pinning");
    await Promise.all([mkdir(ring), mkdir(a), mkdir(b)]);
    const file = "1730000000000-000000.ts";
    const src = path.join(ring, file);
    const destA = path.join(a, file);
    const destB = path.join(b, file);
    await writeFile(src, "closed immutable synthetic TS");

    assert.equal(await persistClosedPinnedSegmentV103(src, destA, true), "hardlink");
    assert.equal(await persistClosedPinnedSegmentV103(src, destB, true), "hardlink");
    const [stA, stB] = await Promise.all([stat(destA), stat(destB)]);
    assert.equal(stA.ino, stB.ino);
    assert.equal(await persistClosedPinnedSegmentV103(src, destA, true), "existing");

    const other = path.join(ring, "other.ts");
    await writeFile(other, "DIFFERENT FILE CONTENT");
    await assert.rejects(
      persistClosedPinnedSegmentV103(other, destA, true),
      /pinning_destination_conflict/,
    );

    await rm(src);
    await rm(destA);
    assert.equal(await readFile(destB, "utf8"), "closed immutable synthetic TS");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("cópia convencional continua disponível quando hardlink está desligado", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-copy-pinning-"));
  try {
    const src = path.join(root, "source.ts");
    const dst = path.join(root, "pinned.ts");
    await writeFile(src, "synthetic-only");
    assert.equal(await persistClosedPinnedSegmentV103(src, dst, false), "copy");
    await rm(src);
    assert.equal(await readFile(dst, "utf8"), "synthetic-only");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("canario de captura nao reivindica backlog de clipes na nuvem", async () => {
  const runtime = await readFile(
    new URL("../agent/src/v102/service-runtime.ts", import.meta.url), "utf8",
  );
  const guard = 'if (process.env.MONITORIA_CLIP_POLLING_ENABLED === "false") return;';
  const functionStart = runtime.indexOf("async function tickClipsV102");
  const polling = runtime.indexOf('"/api/agent/v2/clips/pending"', functionStart);
  const disabled = runtime.indexOf(guard, functionStart);
  assert.ok(functionStart >= 0 && disabled > functionStart && polling > disabled,
    "capture-only flag must be checked before the first cloud claim");
});

test("canario dirigido reivindica só um UUID, sem consultar FIFO normal", async () => {
  const source = await readFile(
    new URL("../agent/src/v102/service-runtime.ts", import.meta.url), "utf8",
  );
  assert.match(source, /MONITORIA_SINGLE_CLIP_CANARY_REQUEST_ID/);
  assert.match(source, /if \(this\.__v102SingleClipClaimAttempted\) return/);
  assert.match(source, /this\.__v102SingleClipClaimAttempted = true/);
  assert.match(source, /"\/api\/agent\/v2\/clips\/claim-one"/);
  assert.match(source, /body: JSON\.stringify\(\{ requestId: singleCanaryRequestId \}\)/);
  assert.match(source, /if \(singleCanaryRequestId\) return/);
  const branch = source.slice(
    source.indexOf("if (singleCanaryRequestId) {\n          // Exactly one"),
    source.indexOf("} catch (error) {", source.indexOf("if (singleCanaryRequestId) {\n          // Exactly one")),
  );
  assert.match(branch, /\} else \{[\s\S]*"\/api\/agent\/v2\/clips\/pending"/);
});

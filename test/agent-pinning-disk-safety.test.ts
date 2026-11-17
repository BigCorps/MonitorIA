import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  closedPinningSourcesV103,
  mayCopyPinnedSegmentV103,
  pinnedSpaceReserveV103,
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

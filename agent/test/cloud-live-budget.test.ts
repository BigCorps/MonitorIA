import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, stat, truncate, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GlobalVideoDiskBudget } from "../src/v102/disk-budget";
import { enableV104RtspContinuity } from "../src/v104/rtsp-continuity";

const MiB = 1024 ** 2;
test("small Linux cloud volumes: live headroom is opt-in and bounded by real recent media", {
  skip: process.platform !== "linux",
}, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cloud-budget-"));
  const opt = "MONITORIA_CLOUD_LIVE_HEADROOM";
  const cap = "MONITORIA_VIDEO_BUFFER_MAX_GB";
  const initial = new Map([opt, cap].map(k => [k, process.env[k]] as const));
  try {
    const live = path.join(root, "clip-buffer", "camera", "live.ts");
    const pin = path.join(root, "event-video-evidence", "camera", "job.pinning", "pin.ts");
    for (const file of [pin, live]) {
      await mkdir(path.dirname(file), {recursive: true});
      await writeFile(file, "");
    }
    // Sparse files, filesystem readings from an isolated volume.
    let available = 4270;
    const budget = new GlobalVideoDiskBudget(root, async () => ({
      bsize: MiB, blocks: 5960, bavail: available,
    }));
    delete process.env[cap];
    delete process.env[opt];
    await truncate(pin, 499 * MiB);
    await truncate(live, 42 * MiB);
    assert.equal((await budget.stats()).maxVideoBytes, 512 * MiB);
    enableV104RtspContinuity();
    assert.equal((await budget.stats()).maxVideoBytes, 512 * MiB);
    process.env[opt] = "1";
    const now = Date.now();
    for (const [pinned, free] of [[499, 4270], [489, 5365]]) {
      available = free;
      await truncate(pin, pinned * MiB);
      assert.equal((await budget.stats()).maxVideoBytes, 554 * MiB);
      await budget.prune(now - 15 * 60_000);
      assert.equal((await stat(live)).size, 42 * MiB);
      assert.equal((await stat(pin)).size, pinned * MiB);
    }
    await truncate(live, 100 * MiB);
    assert.equal((await budget.stats()).maxVideoBytes, 576 * MiB);
    process.env[cap] = "0.5";
    assert.equal((await budget.stats()).maxVideoBytes, 512 * MiB);
    delete process.env[cap];
    await truncate(live, 42 * MiB);
    available = 4096;
    assert.equal((await budget.stats()).maxVideoBytes, 512 * MiB);
    available = 4000;
    assert.equal((await budget.stats()).maxVideoBytes, 435 * MiB);
    available = 4270;
    const stale = new Date(now - 9 * 60_000);
    await utimes(live, stale, stale);
    assert.equal((await budget.stats()).maxVideoBytes, 512 * MiB);
    await budget.prune(now - 15 * 60_000);
    await assert.rejects(stat(live), {code: "ENOENT"});
    assert.equal((await stat(pin)).size, 489 * MiB);
    assert.equal((await budget.stats()).maxVideoBytes, 512 * MiB);
    await writeFile(live, "new");
    await budget.releaseForEventPressure();
    await assert.rejects(stat(live), {code: "ENOENT"});
    assert.equal((await stat(pin)).size, 489 * MiB);
  } finally {
    for (const [key, value] of initial) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, {recursive:true, force:true});
  }
});

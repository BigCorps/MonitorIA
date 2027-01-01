import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, stat, truncate, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GlobalVideoDiskBudget } from "../src/v102/disk-budget";
import { enableV104RtspContinuity } from "../src/v104/rtsp-continuity";

const MiB = 1024 ** 2;
async function setLiveSize(file: string, mib: number) {
  await truncate(file, mib * MiB);
  // stat reports fractional milliseconds, Date.now() uses whole milliseconds.
  const recent = new Date(Date.now()-1000);
  await utimes(file, recent, recent);
}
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
    await setLiveSize(live, 42);
    assert.equal((await budget.stats()).maxVideoBytes, 512 * MiB);
    enableV104RtspContinuity();
    assert.equal((await budget.stats()).maxVideoBytes, 512 * MiB);
    process.env[opt] = "1";
    const now = Date.now();
    for (const [pinned, free] of [[499, 4270], [489, 5365]] as const) {
      available = free;
      await truncate(pin, pinned * MiB);
      assert.equal((await budget.stats()).maxVideoBytes, 554 * MiB);
      await budget.prune(now - 15 * 60_000);
      assert.equal((await stat(live)).size, 42 * MiB);
      assert.equal((await stat(pin)).size, pinned * MiB);
    }
    await setLiveSize(live, 100);
    assert.equal((await budget.stats()).maxVideoBytes, 576 * MiB);
    process.env[cap] = "0.5";
    assert.equal((await budget.stats()).maxVideoBytes, 512 * MiB);
    delete process.env[cap];
    await setLiveSize(live, 42);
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

test("large existing pins: keep only scoped live headroom above the unchanged reserve", {
  skip: process.platform !== "linux",
}, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cloud-heavy-budget-"));
  const cam = "00000000-0000-4000-8000-000000000001";
  const scope = "MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID";
  const opt = "MONITORIA_CLOUD_LIVE_HEADROOM";
  const cap = "MONITORIA_VIDEO_BUFFER_MAX_GB";
  const initial = new Map([opt, cap, scope].map(k => [k, process.env[k]] as const));
  const pin = path.join(root, "event-video-evidence", cam, "evt.pinning", "pin.ts");
  const live = path.join(root, "clip-buffer", cam, "live.ts");
  let free = 4270;
  const fs = new GlobalVideoDiskBudget(root, async () => ({
    bsize: MiB, blocks: 5960, bavail: free,
  }));
  try {
    enableV104RtspContinuity();
    delete process.env[cap];
    process.env[opt] = "1";
    for (const file of [pin, live]) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, "");
    }
    await truncate(pin, 860 * MiB);
    await setLiveSize(live, 42);
    delete process.env[scope];
    assert.equal((await fs.stats()).maxVideoBytes, 554 * MiB);
    process.env[scope] = cam;
    assert.equal((await fs.stats()).maxVideoBytes, 902 * MiB);
    await fs.prune(Date.now() - 15 * 60_000);
    assert.equal((await stat(live)).size, 42 * MiB);
    assert.equal((await stat(pin)).size, 860 * MiB);
    const foreign = path.join(root, "clip-buffer", "different", "old.ts");
    await mkdir(path.dirname(foreign), {recursive: true});
    await writeFile(foreign, "");
    assert.equal((await fs.stats()).maxVideoBytes, 554 * MiB);
    await rm(foreign);
    process.env[scope] = cam.slice(0, -1)+"2";
    assert.equal((await fs.stats()).maxVideoBytes, 554 * MiB);
    process.env[scope] = cam;
    delete process.env[opt];
    assert.equal((await fs.stats()).maxVideoBytes, 512 * MiB);
    process.env[opt] = "1";
    for (const [pinned, available] of [[4055, 1773], [860, 3892], [860, 4159]] as const) {
      free = available;
      await truncate(pin, pinned * MiB);
      assert.ok((await fs.stats()).maxVideoBytes <= 554 * MiB);
    }
    free = 4270;
    await setLiveSize(live, 94);
    assert.equal((await fs.stats()).maxVideoBytes, 924 * MiB);
    process.env[cap] = "0.5";
    assert.equal((await fs.stats()).maxVideoBytes, 512 * MiB);
    delete process.env[cap];
    const stale = new Date(Date.now()-9*60_000);
    await utimes(live, stale, stale);
    assert.equal((await fs.stats()).maxVideoBytes, 512 * MiB);
    await writeFile(live, "new");
    await fs.releaseForEventPressure();
    await assert.rejects(stat(live), {code:"ENOENT"});
    assert.equal((await stat(pin)).size, 860 * MiB);
  } finally {
    for (const [key, value] of initial) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, {recursive:true,force:true});
  }
});

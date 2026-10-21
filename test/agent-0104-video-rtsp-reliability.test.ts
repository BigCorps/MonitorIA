import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, statfs, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GlobalVideoDiskBudget, shouldPreserveLiveTimelineV104, removeVideoFileWithoutCrashingV104 } from "../agent/src/v102/disk-budget";
import { enableV104RtspContinuity } from "../agent/src/v104/rtsp-continuity";

test("1.0.3 stays unchanged; v104 protects recent timeline only with safe disk reserve", () => {
  const now = Date.now();
  const recent = {
    kind: "timeline" as const, modifiedAtMs: now - 60_000,
    nowMs: now, filesystemFreeBytes: 11 * 1024 ** 3,
    emergencyPrune: false,
  };
  assert.equal(shouldPreserveLiveTimelineV104(recent), false);
  enableV104RtspContinuity();
  assert.equal(shouldPreserveLiveTimelineV104(recent), true);
  assert.equal(shouldPreserveLiveTimelineV104({ ...recent, kind: "evidence" }), false);
  assert.equal(shouldPreserveLiveTimelineV104({ ...recent, modifiedAtMs: now - 9 * 60_000 }), false);
  assert.equal(shouldPreserveLiveTimelineV104({ ...recent, filesystemFreeBytes: 5 * 1024 ** 3 }), false);
  assert.equal(shouldPreserveLiveTimelineV104({ ...recent, emergencyPrune: true }), false);
});

test("pinned old evidence cannot consume the soft cap by erasing the live timeline", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-video-budget-"));
  const before = process.env.MONITORIA_VIDEO_BUFFER_MAX_GB;
  try {
    const free = await statfs(root);
    if (Number(free.bavail) * Number(free.bsize) < 6 * 1024 ** 3) {
      t.skip("CI host has less than 6 GiB free; guard purposely disabled");
      return;
    }
    enableV104RtspContinuity();
    const camera = "test-camera";
    const timelineDir = path.join(root, "clip-buffer", camera);
    const evidenceDir = path.join(root, "event-video-evidence", camera, "accepted.pinning");
    await mkdir(timelineDir, { recursive: true });
    await mkdir(evidenceDir, { recursive: true });
    const recent = path.join(timelineDir, "recent.ts");
    const old = path.join(timelineDir, "old.ts");
    const pinned = path.join(evidenceDir, "pin.ts");
    await Promise.all([
      writeFile(recent, Buffer.alloc(4096, 1)),
      writeFile(old, Buffer.alloc(4096, 2)),
      writeFile(pinned, Buffer.alloc(16384, 3)),
    ]);
    const staleAt = new Date(Date.now() - 21 * 60_000);
    await utimes(old, staleAt, staleAt);
    process.env.MONITORIA_VIDEO_BUFFER_MAX_GB = "0.000001";
    const budget = new GlobalVideoDiskBudget(root);
    await budget.prune(Date.now() - 15 * 60_000);
    assert.ok((await stat(recent)).size > 0, "live source survives pinned evidence pressure");
    assert.ok((await stat(pinned)).size > 0, "durably pinned source remains intact");
    await assert.rejects(stat(old), { code: "ENOENT" });
  } finally {
    if (before === undefined) delete process.env.MONITORIA_VIDEO_BUFFER_MAX_GB;
    else process.env.MONITORIA_VIDEO_BUFFER_MAX_GB = before;
    await rm(root, { recursive: true, force: true });
  }
});

test("v104 never labels a live camera process healthy without decoded frames", async () => {
  const service = await readFile(new URL("../agent/src/service.ts", import.meta.url), "utf8");
  const heartbeat = await readFile(new URL("../agent/src/v103/service-runtime.ts", import.meta.url), "utf8");
  assert.match(service, /activeTimeline\(camera\.id\)\?\.frameHealth\(\)\.receivingFrames !== true/);
  assert.match(service, /errorCode: "rtsp_frames_missing"/);
  assert.match(heartbeat, /rtspFrameHealthByCamera/);
  assert.match(heartbeat, /agentProcessUptimeSeconds: Math\.round\(process\.uptime\(\)\)/);
});

test("v104 defers locked Windows FFmpeg segments without crashing the Agent", async () => {
  enableV104RtspContinuity();
  const locked = ["EBUSY", "EPERM", "EACCES"];
  for (const code of locked) {
    const mockRm: typeof rm = async () => {
      const error = Object.assign(new Error("Windows holds MPEG-TS segment"), { code });
      throw error;
    };
    assert.equal(await removeVideoFileWithoutCrashingV104("video.ts", mockRm), false,
      code + " should defer deletion");
  }
  let attempts = 0;
  const unlocked: typeof rm = async () => { attempts++; };
  assert.equal(await removeVideoFileWithoutCrashingV104("video.ts", unlocked), true);
  assert.equal(attempts, 1);
  await assert.rejects(
    removeVideoFileWithoutCrashingV104("video.ts", async () => {
      throw Object.assign(new Error("Unexpected I/O failure"), { code: "EIO" });
    }),
    { code: "EIO" },
    "unexpected failures must still be reported",
  );
});

test("v104 prevents orphaned timer rejections and preserves 1.0.3 runtime", async () => {
  const source = await readFile(new URL("../agent/src/v102/timeline.ts", import.meta.url), "utf8");
  const budget = await readFile(new URL("../agent/src/v102/disk-budget.ts", import.meta.url), "utf8");
  assert.match(source, /if \(v104RtspContinuityEnabled\(\)\) \{\s*void cleanup.catch/);
  assert.match(source, /if \(!v104RtspContinuityEnabled\(\)\) throw error/);
  assert.match(budget, /if \(!removed\) return false/);
  assert.match(budget, /if \(!\(await this.removeFile\(file\)\)\) continue/);
});

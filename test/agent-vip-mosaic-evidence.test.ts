import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { MosaicEvidenceRenderer, type MosaicRecording } from "../agent/src/vip-mosaic/evidence";
import { MosaicRecordingBuffer } from "../agent/src/vip-mosaic/recording-buffer";
import { gridRects, type MosaicWindow } from "../agent/src/vip-mosaic/layout";

const run = promisify(execFile);
const ffmpeg = process.env.MONITORIA_VIP_TEST_FFMPEG ?? "ffmpeg";
const ffprobe = process.env.MONITORIA_VIP_TEST_FFPROBE ?? "ffprobe";
const encoder = process.env.MONITORIA_VIP_TEST_FFMPEG ? "libopenh264" : "libx264";
const layout: MosaicWindow = {
  windowId: "fixture-window", revision: "confirmed", groupId: "fixture-group", width: 318, height: 238,
  tiles: gridRects(2, 2).map((rect, idx) => ({ cameraId: `camera-${idx}`, sourceId: `source-${idx}`, rect })),
};

test("renders a bounded individual video and JPEG from a real recording, without neighboring tiles or audio", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "vip-mosaic-evidence-"));
  try {
    const source = path.join(root, "source.mp4");
    await run(ffmpeg, [
      "-v", "error", "-f", "lavfi", "-i", "color=blue:size=318x238:rate=10:duration=4",
      "-f", "lavfi", "-i", "sine=frequency=600:duration=4",
      "-vf", "drawbox=0:0:159:238:red:t=fill,drawbox=159:119:158:119:green:t=fill",
      "-c:v", encoder, "-threads", "1", "-c:a", "aac", "-shortest", source,
    ], { timeout: 15_000 });
    const recording: MosaicRecording = {
      path: source, windowId: layout.windowId, revision: layout.revision,
      startsAtMs: 1_000, endsAtMs: 5_000, verifiedCameraIds: ["camera-1"],
    };
    const renderer = new MosaicEvidenceRenderer({ ffmpeg, ffprobe, h264Encoder: encoder }, { root, restricted: true });
    const options = { layout, recording, cameraId: "camera-1", startsAtMs: 2_000, endsAtMs: 4_000 };
    await assert.rejects(renderer.render({ ...options, cameraId: "camera-0" }), /unverified/);
    await assert.rejects(renderer.render({ ...options, endsAtMs: 6_000 }), /interval/);
    await assert.rejects(renderer.render({ ...options, recording: { ...recording, revision: "changed" } }), /unverified/);
    const video = await readFile(source);
    const ring = await MosaicRecordingBuffer.open({ root, restricted: true,
      windowId: layout.windowId, revision: layout.revision, cameraIds: layout.tiles.map(({ cameraId }) => cameraId),
      maximumAgeMs: 10_000, maximumBytes: video.length, maximumSegments: 1 });
    await ring.append(recording, video, 5_000);
    await assert.rejects(ring.use("camera-0", 2_000, 4_000, 5_000, () => renderer.render(options)), /unverified_interval/);
    const pending = ring.use("camera-1", 2_000, 4_000, 5_000, (recording) => renderer.render({ ...options, recording }));
    await assert.rejects(renderer.render(options), /busy/);
    await assert.rejects(ring.append({ ...recording, startsAtMs: 6_000, endsAtMs: 10_000 }, video, 10_000), /budget_in_use/);
    const result = await pending;
    await ring.prune(11_000);
    await assert.rejects(ring.use("camera-1", 2_000, 4_000, 11_000, () => renderer.render(options)), /unverified_interval/);
    assert.equal((await readdir(root)).filter((name) => name.startsWith("mosaic-ring-")).length, 1);
    await ring.close();
    assert.equal((await readdir(root)).filter((name) => name.startsWith("mosaic-ring-")).length, 0);
    assert.equal(result.cameraId, "camera-1");
    assert.equal(result.width, 158);
    assert.equal(result.height, 118);
    assert.equal(result.durationSeconds, 2);

    // Decode every pixel of the first video frame and representative JPEG.
    // Neither the red left tile nor the green lower tile may enter either file.
    for (const evidence of [result.clip, result.image]) {
      const frame = await run(ffmpeg, [
        "-v", "error", "-i", evidence, "-an", "-frames:v", "1", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
      ], { encoding: "buffer", timeout: 10_000 });
      assert.equal(frame.stdout.length, result.width * result.height * 3);
      for (let i = 0; i < frame.stdout.length; i += 3) {
        const [r, g, b] = frame.stdout.subarray(i, i + 3);
        assert.ok(b! > r! + 30 && b! > g! + 30);
      }
    }
    assert.deepEqual((await readdir(path.dirname(result.clip))).sort(), ["event.jpg", "event.mp4"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

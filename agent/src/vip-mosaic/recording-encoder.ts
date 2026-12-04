import type { MosaicTiming } from "./performance.js";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function encodeMosaicRecording({ root, ffmpeg, encoder, env, frames, capturedAtMs, signal, timing }: {
  root: string; ffmpeg: string; encoder: "libopenh264" | "libx264"; env: NodeJS.ProcessEnv;
  frames: readonly Buffer[]; capturedAtMs: readonly number[]; signal?: AbortSignal; timing?: MosaicTiming;
}) {
  const temporary = await mkdtemp(path.join(root, "segment-"));
  try {
    const diskStarted = performance.now();
    const manifest = ["ffconcat version 1.0"];
    for (const [index, frame] of frames.entries()) {
      const name = `frame-${index}.jpg`;
      await writeFile(path.join(temporary, name), frame, { flag: "wx", mode: 0o600 });
      manifest.push(`file ${name}`);
      const next = capturedAtMs[index + 1];
      if (next !== undefined) manifest.push(`duration ${((next - capturedAtMs[index]!) / 1000).toFixed(3)}`);
    }
    const input = path.join(temporary, "frames.ffconcat");
    await writeFile(input, manifest.join("\n") + "\n", { flag: "wx", mode: 0o600 });
    const output = path.join(temporary, "output.mp4");
    timing?.("segmentDisk", performance.now() - diskStarted);
    const encodeStarted = performance.now();
    await run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file",
      "-f", "concat", "-safe", "1", "-i", input, "-fps_mode", "vfr",
      "-an", "-c:v", encoder, "-pix_fmt", "yuv420p", "-threads", "2", output],
    { timeout: 30_000, env, windowsHide: true, signal });
    timing?.("segmentEncode", performance.now() - encodeStarted);
    return await readFile(output);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

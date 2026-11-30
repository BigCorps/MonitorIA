import { execFile } from "node:child_process";
import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { VIDEO_MAX_CLIP_BYTES, VIDEO_TARGET_KBPS } from "../v102/video-policy.js";
import { assessClipIntegrityV103 } from "../v103/clip-integrity.js";
import { pixelRect, validateMosaicWindows, type MosaicWindow, type MosaicRect } from "./layout.js";

const run = promisify(execFile);

export type MosaicRecording = {
  path: string;
  windowId: string;
  revision: string;
  startsAtMs: number;
  endsAtMs: number;
  /** The active capture mode cleared these cameras for the whole interval. */
  eligibleCameraIds: readonly string[];
};

async function probe(ffprobe: string, file: string, env?: NodeJS.ProcessEnv) {
  const { stdout } = await run(ffprobe, [
    "-v", "error", "-protocol_whitelist", "file", "-show_entries",
    "format=duration:stream=codec_type,width,height", "-of", "json", file,
  ], { timeout: 15_000, maxBuffer: 256_000, windowsHide: true, env });
  return JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
  };
}

export function mosaicEvidenceCrop(tile: MosaicRect, mosaicWidth: number, mosaicHeight: number) {
  const rect = pixelRect(tile, mosaicWidth, mosaicHeight);
  // Chroma subsampling must not round a crop into a neighboring tile.
  const x = Math.ceil(rect.x / 2) * 2;
  const y = Math.ceil(rect.y / 2) * 2;
  const width = Math.floor((rect.x + rect.width - x) / 2) * 2;
  const height = Math.floor((rect.y + rect.height - y) / 2) * 2;
  if (width < 16 || height < 16) throw new Error("mosaic_evidence_empty_crop");
  return { x, y, width, height };
}

export class MosaicEvidenceRenderer {
  private busy = false;

  constructor(private readonly tools: { ffmpeg: string; ffprobe: string; h264Encoder?: "libx264" | "libopenh264" },
    private readonly storage: { root: string; restricted: boolean; childEnv?: NodeJS.ProcessEnv }) {}

  async render(input: {
    layout: MosaicWindow;
    cameraId: string;
    recording: MosaicRecording;
    startsAtMs: number;
    endsAtMs: number;
    representativeAtMs?: number;
  }) {
    if (this.busy) throw new Error("mosaic_evidence_busy");
    this.busy = true;
    let temporary: string | undefined;

    try {
      const { layout, cameraId, recording, startsAtMs, endsAtMs } = structuredClone(input);
      if (!this.storage.restricted) throw new Error("mosaic_evidence_storage_unprotected");
      validateMosaicWindows([layout]);
      const tile = layout.tiles.find((item) => item.cameraId === cameraId);
      if (!tile || recording.windowId !== layout.windowId || recording.revision !== layout.revision ||
          !recording.eligibleCameraIds.includes(cameraId)) throw new Error("mosaic_evidence_unverified");
      const representative = input.representativeAtMs ?? startsAtMs + Math.floor((endsAtMs - startsAtMs) / 2);
      const offset = (startsAtMs - recording.startsAtMs) / 1_000;
      const seconds = (endsAtMs - startsAtMs) / 1_000;
      if (![recording.startsAtMs, recording.endsAtMs, startsAtMs, endsAtMs, representative].every(Number.isSafeInteger) ||
          offset < 0 || seconds < 1 || seconds > 310 || endsAtMs > recording.endsAtMs ||
          representative < startsAtMs || representative >= endsAtMs) throw new Error("mosaic_evidence_interval");

      const root = await realpath(this.storage.root);
      const file = await realpath(recording.path);
      const relative = path.relative(root, file);
      if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ||
          !(await lstat(recording.path)).isFile()) throw new Error("mosaic_evidence_input_location");
      const source = await probe(this.tools.ffprobe, file, this.storage.childEnv);
      const video = source.streams?.filter((stream) => stream.codec_type === "video");
      if (video?.length !== 1 || video[0]!.width !== layout.width || video[0]!.height !== layout.height) {
        throw new Error("mosaic_evidence_resolution");
      }

      const { x, y, width, height } = mosaicEvidenceCrop(tile.rect, layout.width, layout.height);

      const sourceSeconds = Number(source.format?.duration);
      // The full clip contains only the observed frames. Keep the final
      // packet when the muxer rounds its PTS to the input media time base.
      const wholeRecording = startsAtMs === recording.startsAtMs && endsAtMs === recording.endsAtMs;
      const limit = wholeRecording && Number.isFinite(sourceSeconds) && sourceSeconds <= seconds + 0.08
        ? Math.max(seconds, sourceSeconds) : seconds;

      temporary = await mkdtemp(path.join(root, "tile-evidence-"));
      const clip = path.join(temporary, "event.mp4");
      const image = path.join(temporary, "event.jpg");
      const options = { timeout: 120_000, maxBuffer: 256_000, windowsHide: true, env: this.storage.childEnv };
      const ffmpeg = (args: string[]) => run(this.tools.ffmpeg, [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-protocol_whitelist", "file", ...args,
      ], options);
      await ffmpeg([
        "-noautorotate", "-ss", String(offset), "-i", file, "-t", String(limit), "-map", "0:v:0",
        "-an", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
        "-fps_mode", "passthrough", "-vf", `crop=${width}:${height}:${x}:${y}:exact=1,setsar=1`, "-c:v", this.tools.h264Encoder ?? "libopenh264",
        "-b:v", `${VIDEO_TARGET_KBPS}k`, "-maxrate", `${Math.round(VIDEO_TARGET_KBPS * 1.25)}k`,
        "-bufsize", `${VIDEO_TARGET_KBPS * 2}k`, "-threads", "2", "-pix_fmt", "yuv420p", "-movflags", "+faststart", clip,
      ]);
      const output = await probe(this.tools.ffprobe, clip, this.storage.childEnv);
      const durationSeconds = Number(output.format?.duration);
      if (output.streams?.length !== 1 || output.streams[0]?.codec_type !== "video" ||
          output.streams[0].width !== width || output.streams[0].height !== height ||
          !assessClipIntegrityV103(seconds, durationSeconds).accepted || durationSeconds > seconds + 0.25) {
        throw new Error("mosaic_evidence_output_integrity");
      }
      await ffmpeg([
        "-ss", String(Math.min((representative - startsAtMs) / 1_000, Math.max(0, durationSeconds - 0.2))),
        "-i", clip, "-map", "0:v:0", "-frames:v", "1", "-q:v", "3", "-threads", "1", image,
      ]);
      const clipBytes = (await lstat(clip)).size;
      const imageBytes = (await lstat(image)).size;
      if (!clipBytes || !imageBytes) throw new Error("mosaic_evidence_output_empty");
      if (clipBytes > VIDEO_MAX_CLIP_BYTES || imageBytes > 2 * 1024 * 1024) throw new Error("mosaic_evidence_output_over_budget");
      return { cameraId, clip, image, width, height, durationSeconds };
    } catch (error) {
      if (temporary) await rm(temporary, { recursive: true, force: true });
      // Native child errors can include identifiers and file paths. Only
      // fixed, local diagnostics leave this module.
      if (error instanceof Error && /^mosaic_evidence_[a-z_]+$/.test(error.message)) throw error;
      throw new Error("mosaic_evidence_encoding_failed");
    } finally {
      this.busy = false;
    }
  }
}

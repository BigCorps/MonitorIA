import { VIDEO_TARGET_KBPS } from "./video-policy.js";

// Per-installation opt-in. No change to fiscal assembly or another camera.
export function pinnedEventEnabled(camera: unknown): boolean {
  return process.platform === "linux" && process.env.MONITORIA_LINUX_PINNED_RETRY === "1" &&
    typeof camera === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(camera) &&
    camera === process.env.MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID;
}

type Part = { name: string; modifiedAt: number; bytes: number };

export function allowPinnedRetry(parts: Part[], platform: string, flag?: string) {
  if (flag !== "1" || platform !== "linux" || !parts.length || parts.length > 160) return false;
  const run = parts[0]!.name.slice(0, 13);
  let last = -1, stamp = 0, total = 0;
  for (const part of parts) {
    if (!/^\d{13}-\d{6}\.ts$/.test(part.name) || part.name.slice(0, 13) !== run ||
        !Number.isSafeInteger(part.bytes) || part.bytes < 752 || part.bytes % 188 ||
        part.bytes > 8 * 2**20 || !Number.isFinite(part.modifiedAt)) return false;
    const index = Number(part.name.slice(14, 20));
    if (last >= 0 && (index !== last+1 || part.modifiedAt <= stamp || part.modifiedAt-stamp > 10000)) return false;
    total += part.bytes;
    last = index;
    stamp = part.modifiedAt;
  }
  return total <= 128 * 2**20;
}

// Keep in sync with assessClipIntegrityV103. The final probe remains mandatory.
export function shortPinnedCopy(expected: number, actual: number) {
  return Number.isFinite(expected) && expected > 0 && expected <= 310 &&
    Number.isFinite(actual) && actual > 0 &&
    (actual + Math.max(1.5, Math.min(4, expected * .06)) < expected || actual / expected < .94);
}

// The Linux bundle qualified for this pilot provides libopenh264.
// Use the existing target bitrate without inventing frames across a gap.
export function pinnedVideoArgs() {
  return ["-an", "-c:v", "libopenh264", "-threads", "1", "-b:v", VIDEO_TARGET_KBPS+"k",
    "-maxrate", Math.round(VIDEO_TARGET_KBPS*1.25)+"k", "-bufsize", VIDEO_TARGET_KBPS*2+"k",
    "-pix_fmt", "yuv420p", "-fps_mode", "vfr", "-bf", "0"];
}

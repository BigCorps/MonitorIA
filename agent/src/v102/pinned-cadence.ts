import { execFile } from "node:child_process";
import { promisify } from "node:util";

type Window = { startedAt: number; modifiedAt: number };
type Packet = { pts?: number; dts?: number; flags?: string; tags?: Record<string, string> };
type Probe = { packets?: Packet[]; streams?: { codec_name?: string; time_base?: string }[] };

// A 20 ms packet duration at every TS boundary can shorten a long retry
// by seconds. Each source resets its timestamps. Estimate only the missing
// last step from that TS's own cadence, as in pinnedJoinMatches. File
// close times and the expected 15 fps are cross-checks, never durations.
export function measuredPinnedDurations(
  report: Probe, parts: Window[], endMs: number,
): number[] | null {
  if (!Array.isArray(report?.streams) || report.streams.length !== 1 ||
      report.streams[0]?.codec_name !== "h264" || report.streams[0]?.time_base !== "1/90000" ||
      !Array.isArray(report.packets) || !parts.length || parts.length > 160 ||
      report.packets.length > parts.length * 60 || !Number.isFinite(endMs)) return null;

  const origin = parts[0]!.startedAt;
  const durations: number[] = [];
  let index = 0, cursorUs = 0, elapsedMs = 0, correctedTicks = 0;
  for (const part of parts) {
    const span = report.packets[index]?.tags?.["lavf.concatdec.duration"];
    const ticks: number[] = [];
    const steps: number[] = [];
    while (index < report.packets.length) {
      const packet = report.packets[index]!;
      if (packet?.tags?.["lavf.concatdec.start_time"] !== String(cursorUs)) break;
      const pts = packet.pts;
      if (packet.tags["lavf.concatdec.duration"] !== span ||
          typeof pts !== "number" || !Number.isSafeInteger(pts) || pts !== packet.dts ||
          !/^[K_]_{1,2}$/.test(packet.flags ?? "") || ticks.length >= 60) return null;
      if (!ticks.length) {
        if (packet.flags?.[0] !== "K" || Math.abs(pts - cursorUs * 9 / 100) > 1) return null;
      } else {
        const step = pts - ticks.at(-1)!;
        if (step < 3600 || step > 9000 ||
            Math.abs(pts - ticks[0]! - ticks.length * 6000) > 5400) return null;
        steps.push(step);
      }
      ticks.push(pts);
      index++;
    }
    if (ticks.length !== 30 && ticks.length !== 60) return null;
    const lastStep = steps.sort((a,b) => a-b)[Math.floor(steps.length / 2)]!;
    if (lastStep < 4500 || lastStep > 7200 || steps.at(-1)! > lastStep * 1.75) return null;
    const spanTicks = ticks.at(-1)! - ticks[0]!;
    // The packet duration field is a demuxer estimate. It can change
    // across TS, and is not necessarily what concat used at a boundary.
    // Validate the actual concat span relative to the observed PTS.
    if (typeof span !== "string" || !/^\d{7}$/.test(span)) return null;
    const tailTicks = Math.round(Number(span) * 9 / 100) - spanTicks;
    if (tailTicks < 0 || tailTicks > 9000) return null;
    const seconds = (spanTicks + lastStep) / 90000;
    const wallMs = part.modifiedAt - part.startedAt;
    const expectedMs = ticks.length * 1000 / 15;
    if (!Number.isFinite(wallMs) || Math.abs(wallMs - seconds * 1000) > 50 ||
        Math.abs(wallMs - expectedMs) > 50 ||
        Math.abs(part.startedAt - origin - elapsedMs) > 100) return null;
    elapsedMs += expectedMs;
    if (Math.abs(part.modifiedAt - origin - elapsedMs) > 100) return null;
    // Per-segment jitter must not turn into cumulative positive drift.
    // Otherwise -t could silently discard real frames at the end.
    correctedTicks += spanTicks + lastStep;
    const correctedMs = correctedTicks / 90;
    if (correctedMs > elapsedMs + 40 || correctedMs > part.modifiedAt - origin + 50 ||
        correctedMs < elapsedMs - 1500) return null;
    cursorUs += Number(span);
    durations.push(seconds);
  }
  if (index !== report.packets.length || correctedTicks <= Math.round(cursorUs * 9 / 100) ||
      parts.at(-1)!.modifiedAt < endMs - 1000 ||
      origin + elapsedMs < endMs - 1000) return null;
  return durations;
}

// One bounded metadata probe of the already protected concat list, after
// a short stream copy only. No extra work for successful copies or PDV.
export async function probePinnedCadence(
  probe: string, list: string, parts: Window[], endMs: number,
): Promise<number[] | null> {
  try {
    const { stdout, stderr } = await promisify(execFile)(probe, [
      "-v", "error", "-threads", "1", "-fflags", "+genpts", "-protocol_whitelist", "file",
      "-format_whitelist", "concat,mpegts", "-f", "concat", "-safe", "0",
      "-segment_time_metadata", "1", "-select_streams", "v:0", "-show_entries",
      "packet=pts,dts,flags:packet_tags=lavf.concatdec.start_time,lavf.concatdec.duration:packet_side_data=:stream=time_base,codec_name",
      "-of", "json=compact=1", list,
    ], { timeout: 15000, maxBuffer: 4 * 1024 ** 2, killSignal: "SIGKILL" });
    if (stderr.trim()) return null;
    return measuredPinnedDurations(JSON.parse(stdout), parts, endMs);
  } catch {
    return null;
  }
}

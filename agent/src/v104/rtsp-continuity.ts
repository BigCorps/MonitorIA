/**
 * Opt-in RTSP continuity watchdog for MonitorIA 1.0.4 only.
 * Deliberately not activated by the frozen v1.0.3 entrypoint.
 *
 * A running FFmpeg PID is not proof of a working camera: a stalled RTSP
 * socket can remain open forever while detections and Avisos stop.
 */
let v104Enabled = false;
export function enableV104RtspContinuity() { v104Enabled = true; }
export function v104RtspContinuityEnabled() { return v104Enabled; }

export const RTSP_WATCHDOG_INTERVAL_MS = 5_000;
export const RTSP_STARTUP_GRACE_MS = 75_000;

/** Per-camera stall detection. Counts decoded frames, never process age. */
export function shouldRestartStalledRtsp(args: {
  nowMs: number;
  launchedAtMs: number;
  lastFrameAtMs: number;
  captureIntervalSeconds: number;
}): boolean {
  const { nowMs, launchedAtMs, lastFrameAtMs } = args;
  if (!Number.isFinite(nowMs) || !Number.isFinite(launchedAtMs) || launchedAtMs <= 0 ||
      nowMs <= launchedAtMs || (lastFrameAtMs > 0 && nowMs < lastFrameAtMs)) return false;
  const configuredInterval = Number.isFinite(args.captureIntervalSeconds)
    ? Math.max(0.2, Math.min(60, args.captureIntervalSeconds))
    : 1;
  // Default 1-second capture gets a 60-second stall budget. Slow profiles
  // have up to 180 seconds; this avoids a false positive on sparse feeds.
  const staleThresholdMs = Math.min(180_000, Math.max(60_000, configuredInterval * 4_000));
  if (lastFrameAtMs <= 0) return nowMs - launchedAtMs >= RTSP_STARTUP_GRACE_MS;
  return nowMs - lastFrameAtMs >= staleThresholdMs;
}

/**
 * Close stale event windows on the last *actual* decoded frame before a
 * reconnect, rather than stretching the event over camera downtime.
 */
export function isNewRtspGeneration(
  previous: number | null,
  current: number | undefined,
): boolean {
  return v104Enabled && previous !== null && current !== undefined &&
    Number.isSafeInteger(current) && current !== previous;
}

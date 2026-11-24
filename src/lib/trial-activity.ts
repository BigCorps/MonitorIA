/**
 * Read-only preview selection for trials whose security analysis rejects
 * routine movement. Samples never create an event or trigger notifications.
 */
export const TRIAL_ACTIVITY_MAX_CARDS = 6;
export const TRIAL_ACTIVITY_MIN_GAP_MS = 20 * 60 * 1000;
export const TRIAL_ACTIVITY_MIN_PEAK_MOTION_PERCENT = 4;

export type TrialActivitySample = {
  id: string;
  started_at: string | null;
  created_at: string;
  local_metrics: unknown;
};

function numericPeak(value: unknown): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const peak = Number((value as Record<string, unknown>).peakMotionPercent);
  return Number.isFinite(peak) && peak >= 0 ? peak : null;
}

export function pickTrialActivitySamples(
  jobs: readonly TrialActivitySample[],
  maxCards = TRIAL_ACTIVITY_MAX_CARDS,
): TrialActivitySample[] {
  const result: TrialActivitySample[] = [];
  const sorted = [...jobs].sort((a, b) =>
    Date.parse(b.started_at ?? b.created_at) - Date.parse(a.started_at ?? a.created_at),
  );
  for (const job of sorted) {
    const at = Date.parse(job.started_at ?? job.created_at);
    if (!Number.isFinite(at) ||
        (numericPeak(job.local_metrics) ?? 0) < TRIAL_ACTIVITY_MIN_PEAK_MOTION_PERCENT) continue;
    if (result.some((previous) => Math.abs(
      Date.parse(previous.started_at ?? previous.created_at) - at,
    ) < TRIAL_ACTIVITY_MIN_GAP_MS)) continue;
    result.push(job);
    if (result.length >= maxCards) break;
  }
  return result;
}

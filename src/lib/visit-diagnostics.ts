import type { ComparisonPlan } from "./visit-comparison";

const gib = 1024 ** 3;


const count = (n: number) => Number.isSafeInteger(n) && n >= 0;

/** Use the existing Cloud capacity snapshot and archive inventory. The free
 * space already excludes both installed Agent volumes. Never invoke cloudctl
 * health here: its operational recovery can stop services.
 */
export type ArchiveForecast = Readonly<{
  hostFreeBytes: number;
  hostReserveBytes: number;
  extraWorkingBytes: number;
  primaryLimitBytes: number;
  /** Effective retention for new checkout segments. Default to 72h until confirmed. */
  primaryRetentionHours?: 30 | 72;
  primaryBytesPerHour: number;
  entranceBytesPerHour: number;
  /** Real expirations of existing segments over the next 72 hours, including
   * legacy segments. Pinned data stays charged. Use zero for unknown releases.
   */
  primaryExpiresByHour: readonly number[];
  primaryUsedBytes: number;
}>;

/** The comparison references checkout segments and only adds entrance segments.
 * Check the peak BEFORE each hour's expiry so a just-in-time deletion cannot
 * fund a new capture. Only future writes use the new retention window.
 */
export function forecastVisitArchive(input: ArchiveForecast) {
  const {hostFreeBytes, hostReserveBytes, primaryUsedBytes, primaryLimitBytes,
    primaryRetentionHours = 72, primaryBytesPerHour, entranceBytesPerHour,
    extraWorkingBytes, primaryExpiresByHour} = input;
  if (![hostFreeBytes, hostReserveBytes, primaryUsedBytes, primaryLimitBytes,
        primaryBytesPerHour, entranceBytesPerHour, extraWorkingBytes].every(count) ||
      !primaryBytesPerHour || !entranceBytesPerHour || !primaryLimitBytes ||
      (primaryRetentionHours !== 30 && primaryRetentionHours !== 72) ||
      !Array.isArray(primaryExpiresByHour) || primaryExpiresByHour.length !== 72) {
    throw new Error("invalid_visit_forecast");
  }
  const reserve = Math.max(hostReserveBytes, 20 * gib);
  let expired = 0, minimumFreeBytes = hostFreeBytes - extraWorkingBytes;
  let firstRiskHour: number | null = null;
  let primaryAtRisk = false;
  // Keep the full legacy horizon plus one hour of overlap even after switching to 30h.
  for (let h = 1; h <= 73; h++) {
    const primaryGrowth = Math.min(h, primaryRetentionHours + 1) * primaryBytesPerHour - expired;
    const entranceGrowth = Math.min(h, 31) * entranceBytesPerHour;
    const remaining = hostFreeBytes - extraWorkingBytes - primaryGrowth - entranceGrowth;
    if (!Number.isSafeInteger(remaining)) throw new Error("invalid_visit_forecast");
    minimumFreeBytes = Math.min(remaining, minimumFreeBytes);
    primaryAtRisk ||= primaryUsedBytes + primaryGrowth > primaryLimitBytes;
    if (primaryAtRisk || remaining < reserve) firstRiskHour ??= h;
    if (h <= 72) {
      const bucket = primaryExpiresByHour[h-1];
      if (!count(bucket) || bucket > primaryUsedBytes - expired) {
        throw new Error("invalid_visit_expiry");
      }
      expired += bucket;
    }
  }
  return {fits: firstRiskHour === null, firstRiskHour, minimumFreeBytes, primaryAtRisk,
    shortfallBytes: Math.max(0, reserve - minimumFreeBytes)};
}

type CameraHealth = Readonly<{
  cameraId: string;
  lastSegmentEndMs: number | null; gapSeconds: number | null;
  clipSeconds: number | null; pendingClips: number | null;
  evidenceAtRisk: boolean | null;
}>;
export type VisitHealth = Readonly<{
  measuredMs: number; nowMs: number; maxAgeMs: number;
  entrance: CameraHealth; checkout: CameraHealth;
  // cloudctl.capacity.blocked has a separate new-installation disk check.
  blocked: readonly string[];
  queueSeconds: number | null;
  secondsToDeadline: number;
  archive: ArchiveForecast;
}>;

function cameraStatus(c: CameraHealth, h: VisitHealth) {
  const ageMs = c.lastSegmentEndMs === null ? null : h.nowMs - c.lastSegmentEndMs;
  const fresh = ageMs !== null && Number.isSafeInteger(ageMs) && ageMs >= h.nowMs - h.measuredMs && ageMs <= h.maxAgeMs;
  const known = c.pendingClips !== null && count(c.pendingClips) && c.clipSeconds !== null &&
    Number.isFinite(c.clipSeconds) && c.clipSeconds > 0;
  return {ageMs, gapSeconds:c.gapSeconds, clipSeconds:c.clipSeconds, pendingClips:c.pendingClips,
    evidenceAtRisk:c.evidenceAtRisk,
    clear:fresh && known && c.gapSeconds === 0 && c.evidenceAtRisk === false};
}

/** Diagnostic only. No activation, publication, claims, cleanup or inference. */
export function visitDiagnostics(plan: ComparisonPlan, h: VisitHealth) {
  if (plan.mode === "off") return {state:"off", reason:plan.reason} as const;
  if (plan.cameras.entrance !== h.entrance.cameraId || plan.cameras.checkout !== h.checkout.cameraId) {
    return {state:"hold", reason:"camera_mismatch"} as const;
  }
  if (plan.checkedAtMs !== h.nowMs || ![h.measuredMs, h.nowMs, h.maxAgeMs].every(n => count(n) && n > 0) ||
      h.measuredMs > h.nowMs || h.nowMs - h.measuredMs > h.maxAgeMs) {
    return {state:"hold", reason:"stale_health"} as const;
  }
  const entrance = cameraStatus(h.entrance, h);
  const checkout = cameraStatus(h.checkout, h);
  const disk = forecastVisitArchive(h.archive);
  const reasons: string[] = [];
  if (!entrance.clear || !checkout.clear) reasons.push("capture");
  if (!disk.fits) reasons.push("disk");
  if (h.blocked.some(code => code !== "disk_reserve" && code !== "network_slots_exhausted")) {
    reasons.push("host");
  }
  if (h.queueSeconds === null || !Number.isFinite(h.queueSeconds) || h.queueSeconds < 0 ||
      !Number.isFinite(h.secondsToDeadline) || h.queueSeconds >= h.secondsToDeadline) reasons.push("queue");
  return {state:reasons.length ? "hold" : "eligible", reasons, disk, entrance, checkout,
    queueHours:h.queueSeconds === null ? null : h.queueSeconds / 3600,
    policy:plan.policy} as const;
}

export type DailySample = Readonly<{
  assessmentKey: string; complete: boolean;
  visits: number; linked: number; inconclusive: number;
  checkedAlerts: number; falseAlerts: number;
  qwenCalls: number; qwenSeconds: number;
  lunaCalls: number; vercelMediaBytes: number;
  /** Comparable, fully allocated daily BRL cents. Unknown costs must stay null. */
  costCents: number | null;
}>;

/** Compare the same authorized period/source revision only. A partial or
 * unpriced baseline cannot imply a saving. Shared VM cost is not avoidable.
 */
export function compareVisitDay(plan: ComparisonPlan, current: DailySample, candidate: DailySample) {
  if (plan.mode !== "compare") return {state:"off"} as const;
  for (const s of [current, candidate]) {
    if (s.assessmentKey !== plan.scope.assessmentKey ||
        ![s.visits,s.linked,s.inconclusive,s.checkedAlerts,s.falseAlerts,s.qwenCalls,
          s.lunaCalls,s.vercelMediaBytes].every(count) ||
        !Number.isFinite(s.qwenSeconds) || s.qwenSeconds < 0 ||
        (s.costCents !== null && !count(s.costCents)) ||
        s.linked > s.visits || s.inconclusive > s.visits || s.falseAlerts > s.checkedAlerts) {
      throw new Error("invalid_visit_sample");
    }
  }
  const complete = current.complete === true && candidate.complete === true;
  const isolated = candidate.lunaCalls === 0 && candidate.vercelMediaBytes === 0;
  const savingCents = complete && isolated && current.costCents !== null && candidate.costCents !== null
    ? current.costCents - candidate.costCents : null;
  const falseRate = (s: DailySample) => s.checkedAlerts ? s.falseAlerts / s.checkedAlerts : null;
  return {state:!isolated ? "isolation_violation" : complete ? "complete" : "partial",
    savingCents, savingRatio:savingCents !== null && current.costCents ? savingCents / current.costCents : null,
    currentFalseRate:falseRate(current), candidateFalseRate:falseRate(candidate),
    fewerLunaCalls:current.lunaCalls - candidate.lunaCalls,
    fewerMediaBytes:current.vercelMediaBytes - candidate.vercelMediaBytes,
    moreLinkedVisits:candidate.linked - current.linked,
    moreInconclusive:candidate.inconclusive - current.inconclusive,
    extraQwenSeconds:candidate.qwenSeconds - current.qwenSeconds,
    extraQwenCalls:candidate.qwenCalls - current.qwenCalls} as const;
}

export type DiskPressure = "attention" | "warning" | "critical";
export type AgentDiskWarning = {
  agentId: string;
  agentName: string;
  freeGb: number;
  level: DiskPressure;
};
const GIB = 1024 ** 3;
export const AGENT_HEALTH_MAX_AGE_MS = 15 * 60_000;

/** Matches the existing Agent disk-health thresholds. */
export function classifyAgentDiskWarning(
  diskFreeBytes: number | null | undefined,
  recordedAt: string | null | undefined,
  nowMs = Date.now(),
): { level: DiskPressure; freeGb: number } | null {
  const observed = Date.parse(recordedAt ?? "");
  if (typeof diskFreeBytes !== "number" || !Number.isFinite(diskFreeBytes) ||
      diskFreeBytes < 0 || !Number.isFinite(observed) || observed > nowMs + 60_000 ||
      nowMs - observed > AGENT_HEALTH_MAX_AGE_MS) return null;
  const freeGb = diskFreeBytes / GIB;
  const level: DiskPressure | null =
    freeGb < 4 ? "critical" : freeGb < 6 ? "warning" : freeGb < 10 ? "attention" : null;
  return level ? { level, freeGb } : null;
}

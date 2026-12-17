/**
 * Explicit camera-profile opt-in. The caller supplies only the already
 * authorized, validated frames; never retrieve additional media here.
 * Preserve all such evidence, including the extra frame, in time order.
 */
export const COMPLETE_TEMPORAL_EVIDENCE_GOAL = "Análise temporal completa — todos os quadros disponíveis";

type TemporalProfile = {
  cameraId: string;
  monitoringGoals: readonly string[];
};

export function usesCompleteTemporalEvidence(
  cameraId: string,
  profile: TemporalProfile,
): boolean {
  return profile.cameraId === cameraId &&
    profile.monitoringGoals.some(goal => goal.trim() === COMPLETE_TEMPORAL_EVIDENCE_GOAL);
}

export function orderCompleteTemporalEvidence<T extends { capturedAt: string }>(
  frames: readonly T[],
): T[] {
  return [...frames].sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
}

import type { VisualCheckout } from "./reconciliation";

/**
 * Primeiro motor de conferência: RECEBE anotações/track-events já detectados,
 * não extrai produtos de vídeo nem inventa IA. TrackId é efêmero por sessão.
 * Em produção cada embalagem precisa de trajetória individual certificada.
 */
export type CrossingSample = Readonly<{
  observationId: string;
  trackId: string;
  timestamp: string; // timestamp de câmera com fuso explícito
  movement: "presented" | "bagged" | "returned" | "occluded";
  confidence: number;
}>;

export type CrossingInput = Omit<VisualCheckout, "observedUnits" | "countConfidence"> &
  Readonly<{ samples: readonly CrossingSample[] }>;

export type CrossingResult = Readonly<{
  status: "counted" | "inconclusive";
  reason: "ok" | "empty" | "invalid" | "occlusion" | "uncertain" | "incomplete";
  visual: VisualCheckout;
  countedTracks: number;
  returnedTracks: number;
}>;

function instant(input: string): number {
  return /(?:Z|[+-]\d{2}:\d{2})$/i.test(input) ? Date.parse(input) : NaN;
}
function inconclusive(input: CrossingInput, reason: CrossingResult["reason"]): CrossingResult {
  return {
    status: "inconclusive", reason, countedTracks: 0, returnedTracks: 0,
    visual: {
      branchId: input.branchId, terminalId: input.terminalId,
      startedAt: input.startedAt, endedAt: input.endedAt,
      clockOffsetSeconds: input.clockOffsetSeconds,
      observedUnits: null, countConfidence: 0,
    },
  };
}
export function countCrossings(input: CrossingInput): CrossingResult {
  const start = instant(input.startedAt), end = instant(input.endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start ||
      !Number.isFinite(input.clockOffsetSeconds) ||
      input.samples.length > 4000 || !input.branchId || !input.terminalId) {
    return inconclusive(input, "invalid");
  }
  if (!input.samples.length) return inconclusive(input, "empty");
  const tracks = new Map<string, "presented" | "bagged" | "returned">();
  const samples = [...input.samples].sort((a, b) => instant(a.timestamp) - instant(b.timestamp));
  const seenObservations = new Set<string>();
  let minimumConfidence = 1;
  let returnedTracks = 0;
  for (const sample of samples) {
    const when = instant(sample.timestamp);
    if (!Number.isFinite(when) || when < start || when > end ||
        !sample.observationId || !sample.trackId ||
        sample.observationId.length > 120 || sample.trackId.length > 120 ||
        seenObservations.has(sample.observationId) ||
        !Number.isFinite(sample.confidence) || sample.confidence < 0 || sample.confidence > 1) {
      return inconclusive(input, "invalid");
    }
    seenObservations.add(sample.observationId);
    minimumConfidence = Math.min(minimumConfidence, sample.confidence);
    if (sample.movement === "occluded") return inconclusive(input, "occlusion");
    if (sample.confidence < 0.9) return inconclusive(input, "uncertain");
    const previous = tracks.get(sample.trackId);
    if (sample.movement === "presented") {
      if (previous !== "bagged") tracks.set(sample.trackId, "presented");
    } else if (sample.movement === "bagged") {
      if (previous === "presented") tracks.set(sample.trackId, "bagged");
      else if (previous !== "bagged") return inconclusive(input, "incomplete");
    } else if (sample.movement === "returned") {
      if (previous === "bagged") { tracks.set(sample.trackId, "returned"); returnedTracks++; }
      else return inconclusive(input, "incomplete");
    } else {
      return inconclusive(input, "invalid");
    }
  }
  const countedTracks = [...tracks.values()].filter(v => v === "bagged").length;
  const incomplete = [...tracks.values()].some(v => v === "presented");
  if (incomplete) return inconclusive(input, "incomplete");
  return {
    status: "counted", reason: "ok", countedTracks, returnedTracks,
    visual: {
      branchId: input.branchId, terminalId: input.terminalId,
      startedAt: input.startedAt, endedAt: input.endedAt,
      clockOffsetSeconds: input.clockOffsetSeconds,
      observedUnits: countedTracks, countConfidence: minimumConfidence,
    },
  };
}

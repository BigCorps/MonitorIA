export const mosaicTimingStages = [
  "captureAge", "authorization", "identity", "jpegEncode", "lumaResize", "motion",
  "segmentDisk", "segmentEncode", "clipEncode", "photoCrop", "evidenceDisk", "evidenceUpload",
  "simulatorCapture", "simulatorPrepare", "simulatorPipe",
] as const;
export type MosaicTimingStage = typeof mosaicTimingStages[number];
export type MosaicTiming = (stage: MosaicTimingStage, milliseconds: number) => void;

const windowSize = 64;

export function createMosaicTimingWindow() {
  const buckets = new Map<MosaicTimingStage, { samples: number[]; next: number }>();
  const add: MosaicTiming = (stage, milliseconds) => {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) return;
    const bucket = buckets.get(stage) ?? { samples: [], next: 0 };
    bucket.samples[bucket.next] = Math.min(300_000, milliseconds);
    bucket.next = (bucket.next + 1) % windowSize;
    buckets.set(stage, bucket);
  };
  return {
    add,
    summary() {
      return Object.fromEntries([...buckets].map(([stage, { samples }]) => {
        const sorted = [...samples].sort((a, b) => a - b);
        return [stage, { count: sorted.length, p95Ms: Math.round(sorted[Math.ceil(sorted.length * .95) - 1]!) }];
      }));
    },
  };
}

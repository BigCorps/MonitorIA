import { z } from "zod";

export const MAX_REQUEST_BYTES = 4_400_000;
export const MAX_FRAME_BYTES = 2 * 1024 * 1024;
export const MAX_TOTAL_FRAME_BYTES = 3 * 1024 * 1024;

const IsoDateSchema = z.string().min(20).max(50).refine(
  (value: string) => !Number.isNaN(new Date(value).getTime()),
);

const TimelineSchema = z.object({
  segmentId: z.string().trim().max(180).optional(),
  segmentStartedAt: IsoDateSchema.optional(),
  offsetMs: z.number().int().min(0).max(30 * 60 * 1000).optional(),
  sourceTimestamp: IsoDateSchema.optional(),
  source: z.literal("rtsp_timeline").optional(),
}).passthrough();

const FrameMetadataSchema = z.object({
  label: z.enum(["start", "peak", "end", "extra"]),
  capturedAt: IsoDateSchema,
  width: z.number().int().positive().max(7680).nullable(),
  height: z.number().int().positive().max(4320).nullable(),
  byteSize: z.number().int().positive().max(MAX_FRAME_BYTES),
  timeline: TimelineSchema.optional(),
}).strict();

const FrameSchema = FrameMetadataSchema.extend({
  imageBase64: z.string().min(1000).max(2_900_000),
}).strict();

const LocalMetricsSchema = z.object({
  planCode: z.enum(["basic", "standard", "intensive"]).optional(),
  peakMotionPercent: z.number().min(0).max(100),
  meanMotionPercent: z.number().min(0).max(100),
  durationSeconds: z.number().min(0).max(900),
  framesObserved: z.number().int().min(1).max(1000000),
  closeReason: z.string().trim().min(1).max(80),
}).passthrough();

const EventMetadataSchema = z.object({
  eventId: z.string().uuid(),
  sessionId: z.string().uuid().nullable(),
  startedAt: IsoDateSchema,
  endedAt: IsoDateSchema,
  localMetrics: LocalMetricsSchema,
}).strict();

export const EventSubmissionSchema = EventMetadataSchema.extend({
  frames: z.array(FrameSchema).min(1).max(4),
}).strict();

export const DirectFrameSchema = FrameMetadataSchema.extend({
  byteSize: z.number().int().min(1024).max(MAX_FRAME_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

/** Manifest-only contract; acceptance is not authorization, storage verification or ACK. */
export const DirectEventSubmissionSchema = EventMetadataSchema.extend({
  frames: z.array(DirectFrameSchema).min(1).max(4),
}).strict().superRefine((event, ctx) => {
  const started = new Date(event.startedAt).getTime();
  const ended = new Date(event.endedAt).getTime();
  if (ended < started || ended - started > 15 * 60 * 1000) {
    ctx.addIssue({ code: "custom", path: ["endedAt"], message: "invalid_event_window" });
  }
  if (new Set(event.frames.map(f => f.label)).size !== event.frames.length) {
    ctx.addIssue({ code: "custom", path: ["frames"], message: "duplicate_frame_labels" });
  }
  if (event.frames.reduce((total, frame) => total + frame.byteSize, 0) > MAX_TOTAL_FRAME_BYTES) {
    ctx.addIssue({ code: "custom", path: ["frames"], message: "event_payload_too_large" });
  }
});

export type DirectFrameManifest = z.infer<typeof DirectFrameSchema>;

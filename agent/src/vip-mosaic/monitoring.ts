import { rm, rmdir } from "node:fs/promises";
import path from "node:path";
import type { NormalizedPoint } from "../types.js";
import { MosaicEvidenceRenderer } from "./evidence.js";
import { MosaicFrameMonitor, type MosaicCaptureFrame } from "./frames.js";
import type { MosaicWindow } from "./layout.js";
import { MosaicRecordingBuffer } from "./recording-buffer.js";

export const MOSAIC_SAMPLE_MS = 500;
const SEGMENT_SAMPLES = 8;
const SEGMENT_MS = SEGMENT_SAMPLES * MOSAIC_SAMPLE_MS;
const SAMPLE_JITTER_MS = 200;
const MAX_JPEG_BYTES = 2 * 1024 * 1024;

type ConsentCheck = (signal: AbortSignal) => Promise<boolean>;
type SourceFrame = Omit<MosaicCaptureFrame, "luma"> & { jpeg: Buffer; confirmConsent?: ConsentCheck };
type Config = {
  layout: MosaicWindow;
  storage: { root: string; restricted: boolean };
  ignored?: ReadonlyMap<string, NormalizedPoint[][]>;
  minimumMotionPercent: number;
  mode?: "verified" | "fixed";
  /** Trusted media adapters. Both operate on the same captured JPEG bytes. */
  decodeLuma: (jpeg: Buffer, width: number, height: number) => Promise<Uint8Array>;
  encodeSegment: (frames: readonly Buffer[]) => Promise<Buffer>;
  renderer: MosaicEvidenceRenderer;
  /** Once called, the receiver owns the evidence for durable delivery or recovery. */
  onEvidence: (item: {
    cameraId: string; startsAtMs: number; endsAtMs: number; representativeAtMs: number;
    peakMotionPercent: number; framesObserved: number;
    evidence: Awaited<ReturnType<MosaicEvidenceRenderer["render"]>>;
  }, signal: AbortSignal) => Promise<void>;
  onSegment?: (items: readonly Parameters<Config["onEvidence"]>[0][], signal: AbortSignal, confirmConsent: () => Promise<boolean>) => Promise<void>;
};
type Segment = { start: number; frames: Buffer[]; peaks: Map<string, { motion: number; frameIndex: number }>; confirmConsent?: ConsentCheck | undefined };

/** One consented window and one confirmed revision. Start a new instance after layout approval. */
export class MosaicMonitoringWindow {
  private readonly frames: MosaicFrameMonitor;
  private segment: Segment | undefined;
  private closedThrough = 0;
  private pending: Promise<unknown> | undefined;
  private closing: Promise<void> | undefined;
  private worker: Promise<void> | undefined;
  private waiting: Segment | undefined;
  private processingFailed = false;
  private skippedSegments = 0;
  private readonly consent = new AbortController();

  private constructor(private readonly config: Config, private readonly recording: MosaicRecordingBuffer) {
    this.frames = new MosaicFrameMonitor(config.layout, config.ignored, undefined, config.mode);
  }

  static async open(config: Config) {
    if (!Number.isFinite(config.minimumMotionPercent) || config.minimumMotionPercent <= 0 || config.minimumMotionPercent > 100) {
      throw new Error("invalid_mosaic_motion_threshold");
    }
    const layout = structuredClone(config.layout);
    const recording = await MosaicRecordingBuffer.open({
      ...config.storage, ...layout, cameraIds: layout.tiles.map(({ cameraId }) => cameraId),
      maximumAgeMs: 60_000, maximumBytes: 32 * 1024 * 1024, maximumSegments: 2,
    });
    try {
      return new MosaicMonitoringWindow({ ...config, layout }, recording);
    } catch (error) {
      await recording.close();
      throw error;
    }
  }

  async accept(input: SourceFrame, now = Date.now()) {
    if (this.pending || this.consent.signal.aborted) throw new Error("mosaic_monitoring_unavailable");
    const pending = this.process(input, now);
    this.pending = pending;
    try {
      return await pending;
    } finally {
      this.pending = undefined;
    }
  }

  private async process(input: SourceFrame, now: number) {
    try {
      const { layout } = this.config;
      const { jpeg: source, confirmConsent, ...metadata } = input;
      const { width, height, capturedAtMs, windowId, revision } = metadata;
      const ready = metadata.content === "mosaic" && windowId === layout.windowId &&
        revision === layout.revision && width === layout.width && height === layout.height &&
        source.length > 0 && source.length <= MAX_JPEG_BYTES &&
        Number.isSafeInteger(capturedAtMs) && capturedAtMs <= now && now - capturedAtMs <= 5000;
      // Snapshot the same exact bytes for motion verification and eventual recording.
      const jpeg = ready ? Buffer.from(source) : null;
      const frame = structuredClone(metadata);
      const luma = jpeg ? await this.config.decodeLuma(jpeg, width, height) : new Uint8Array();
      this.consent.signal.throwIfAborted();
      const samples = this.frames.accept({ ...frame, luma }, now);
      if (!jpeg || !samples.some((sample) => sample.status === "available")) {
        this.segment = undefined;
        if (!this.worker) await this.recording.prune(now);
        return samples;
      }
      if (this.segment && Math.abs(capturedAtMs - (this.segment.start + this.segment.frames.length * MOSAIC_SAMPLE_MS)) > SAMPLE_JITTER_MS) {
        this.segment = undefined;
      }
      const segment = this.segment ??= {
        start: Math.max(this.closedThrough, capturedAtMs), frames: [], peaks: new Map(samples.map(({ cameraId }) => [cameraId, { motion: 0, frameIndex: 0 }])),
      };
      for (const sample of samples) {
        const peak = segment.peaks.get(sample.cameraId);
        if (sample.status !== "available") segment.peaks.delete(sample.cameraId);
        else if (peak && sample.changedPercent > peak.motion) {
          segment.peaks.set(sample.cameraId, { motion: sample.changedPercent, frameIndex: segment.frames.length });
        }
      }
      segment.confirmConsent = confirmConsent;
      segment.frames.push(jpeg);
      if (segment.frames.length === SEGMENT_SAMPLES) {
        this.segment = undefined;
        this.closedThrough = segment.start + SEGMENT_MS;
        this.schedule(segment);
      }
      return samples;
    } catch (error) {
      this.segment = undefined;
      throw error;
    }
  }

  get state() {
    return { skippedSegments: this.skippedSegments, processingFailed: this.processingFailed };
  }

  private schedule(segment: Segment) {
    if (this.worker) {
      // Keep the oldest sealed interval. A burst may drop a raw interval
      // before evidence has been rendered and handed to the durable queue.
      if (this.waiting) this.skippedSegments++;
      else this.waiting = segment;
      return;
    }
    this.worker = (async () => {
      let current: Segment | undefined = segment;
      while (current && !this.consent.signal.aborted) {
        try {
          await this.finishSegment(current);
        } catch {
          if (!this.consent.signal.aborted) this.processingFailed = true;
        }
        current = this.waiting;
        this.waiting = undefined;
      }
      this.worker = undefined;
    })();
  }

  async drain() {
    await this.worker;
    if (this.processingFailed) throw new Error("mosaic_monitoring_processing_failed");
  }

  private async finishSegment(segment: Segment) {
    const { config } = this;
    const start = segment.start;
    const end = start + SEGMENT_MS;
    const moving = [...segment.peaks].filter(([, peak]) => peak.motion >= config.minimumMotionPercent);
    if (!moving.length) {
      await this.recording.prune(end);
      return;
    }
    const allowed = async () => !this.consent.signal.aborted &&
      (!segment.confirmConsent || await segment.confirmConsent(this.consent.signal));
    if (!await allowed()) return;
    const video = await config.encodeSegment(segment.frames);
    if (!await allowed()) return;
    this.consent.signal.throwIfAborted();
    await this.recording.append({
      windowId: config.layout.windowId, revision: config.layout.revision,
      startsAtMs: start, endsAtMs: end, eligibleCameraIds: [...segment.peaks.keys()],
    }, video, end);
    const items: Parameters<Config["onEvidence"]>[0][] = [];
    const remove = (item: Parameters<Config["onEvidence"]>[0]) => rm(path.dirname(item.evidence.image), { recursive: true, force: true });
    try {
      for (const [cameraId, peak] of moving) {
        this.consent.signal.throwIfAborted();
        const representativeAtMs = start + peak.frameIndex * MOSAIC_SAMPLE_MS;
        try {
          const evidence = await this.recording.use(cameraId, start, end, end, (recording) => config.renderer.render({
            layout: config.layout, cameraId, recording, startsAtMs: start, endsAtMs: end, representativeAtMs,
          }));
          const directory = path.dirname(evidence.image);
          if (!await allowed()) {
            await rm(directory, { recursive: true, force: true });
            return;
          }
          const item = { cameraId, startsAtMs: start, endsAtMs: end, representativeAtMs,
            peakMotionPercent: peak.motion, framesObserved: segment.frames.length, evidence };
          if (config.onSegment) items.push(item);
          else {
            await config.onEvidence(item, this.consent.signal);
            await rmdir(directory).catch(() => undefined);
          }
        } catch (error) {
          if (this.consent.signal.aborted) throw error;
          this.processingFailed = true;
        }
      }
      if (items.length && config.onSegment && await allowed()) await config.onSegment(items, this.consent.signal, allowed);
    } finally {
      await Promise.all(items.map(remove));
    }
  }

  close() {
    this.consent.abort(new Error("mosaic_monitoring_consent_revoked"));
    return this.closing ??= (async () => {
      await this.pending?.catch(() => undefined);
      this.waiting = undefined;
      await this.worker;
      this.segment = undefined;
      await this.recording.close();
    })();
  }
}

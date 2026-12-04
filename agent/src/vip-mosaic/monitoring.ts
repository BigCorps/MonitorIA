import type { MosaicTiming } from "./performance.js";
import { rm, rmdir } from "node:fs/promises";
import path from "node:path";
import type { NormalizedPoint } from "../types.js";
import { MosaicEvidenceRenderer } from "./evidence.js";
import { MosaicFrameMonitor, type MosaicCaptureFrame } from "./frames.js";
import type { MosaicWindow } from "./layout.js";
import { MosaicRecordingBuffer } from "./recording-buffer.js";

export const MOSAIC_SAMPLE_MS = 500;
const SEGMENT_SAMPLES = 8;
const MAX_SAMPLE_GAP_MS = 850;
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
  encodeSegment: (frames: readonly Buffer[], capturedAtMs: readonly number[]) => Promise<Buffer>;
  renderer: MosaicEvidenceRenderer;
  /** Once called, the receiver owns the evidence for durable delivery or recovery. */
  onEvidence: (item: {
    cameraId: string; startsAtMs: number; endsAtMs: number; representativeAtMs: number;
    snapshots: readonly { capturedAtMs: number; jpeg: Buffer }[];
    peakMotionPercent: number; framesObserved: number;
    evidence: Awaited<ReturnType<MosaicEvidenceRenderer["render"]>>;
  }, signal: AbortSignal) => Promise<void>;
  analysisSize?: { width: number; height: number };
  timing?: MosaicTiming;
  hasMediaCapacity?: () => Promise<boolean>;
  onSegment?: (items: readonly Parameters<Config["onEvidence"]>[0][], signal: AbortSignal, confirmConsent: () => Promise<boolean>) => Promise<void>;
};
type Segment = { frames: Buffer[]; times: number[]; peaks: Map<string, { motion: number; frameIndex: number }>; confirmConsent?: ConsentCheck | undefined };

/** One consented window and one confirmed revision. Start a new instance after layout approval. */
export class MosaicMonitoringWindow {
  private readonly frames: MosaicFrameMonitor;
  private segment: Segment | undefined;
  private coverageEpoch = 0;
  private segmentsStarted = 0;
  private segmentsCompleted = 0;
  private segmentsDiscarded = { unavailable: 0, gap: 0, processing: 0, backlog: 0 };
  private quietSegments = 0;
  private clipsRendered = 0;
  private lastSamples: ReturnType<MosaicFrameMonitor["accept"]> = [];
  private lastFrameAt: number | undefined;
  private pending: Promise<unknown> | undefined;
  private closing: Promise<void> | undefined;
  private worker: Promise<void> | undefined;
  private waiting: Segment | undefined;
  private processingFailed = false;
  private skippedSegments = 0;
  private readonly consent = new AbortController();

  private constructor(private readonly config: Config, private readonly recording: MosaicRecordingBuffer) {
    this.frames = new MosaicFrameMonitor({ ...config.layout, ...config.analysisSize }, config.ignored, undefined, config.mode);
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

  interrupt() {
    this.coverageEpoch++;
    if (this.segment) this.segmentsDiscarded.gap++;
    this.segment = undefined;
    this.frames.resetCoverage();
  }

  private async process(input: SourceFrame, now: number) {
    const epoch = this.coverageEpoch;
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
      const raster = this.config.analysisSize ?? { width, height };
      const lumaStarted = performance.now();
      const luma = jpeg ? await this.config.decodeLuma(jpeg, raster.width, raster.height) : new Uint8Array();
      this.consent.signal.throwIfAborted();
      if (epoch !== this.coverageEpoch) return [];
      if (jpeg) this.config.timing?.("lumaResize", performance.now() - lumaStarted);
      const motionStarted = performance.now();
      const samples = this.frames.accept({ ...frame, ...raster, luma }, now);
      if (jpeg) this.config.timing?.("motion", performance.now() - motionStarted);
      this.lastSamples = samples;
      if (ready) this.lastFrameAt = capturedAtMs;
      if (!jpeg || !samples.some((sample) => sample.status === "available")) {
        if (this.segment) this.segmentsDiscarded.unavailable++;
        this.segment = undefined;
        if (!this.worker) await this.recording.prune(now);
        return samples;
      }
      if (this.segment && capturedAtMs - this.segment.times.at(-1)! > MAX_SAMPLE_GAP_MS) {
        this.segmentsDiscarded.gap++;
        this.segment = undefined;
      }
      const segment = this.segment ??= {
        frames: [], times: [], peaks: new Map(samples.map(({ cameraId }) => [cameraId, { motion: 0, frameIndex: 0 }])),
      };
      if (segment.frames.length === 0) this.segmentsStarted++;
      for (const sample of samples) {
        const peak = segment.peaks.get(sample.cameraId);
        if (sample.status !== "available") segment.peaks.delete(sample.cameraId);
        else if (peak && sample.changedPercent > peak.motion) {
          segment.peaks.set(sample.cameraId, { motion: sample.changedPercent, frameIndex: segment.frames.length });
        }
      }
      segment.confirmConsent = confirmConsent;
      segment.frames.push(jpeg);
      segment.times.push(capturedAtMs);
      if (segment.frames.length === SEGMENT_SAMPLES) {
        this.segment = undefined;
        this.segmentsCompleted++;
        this.schedule(segment);
      }
      return samples;
    } catch (error) {
      if (this.segment) this.segmentsDiscarded.processing++;
      this.segment = undefined;
      throw error;
    }
  }

  get state() {
    return { skippedSegments: this.skippedSegments, processingFailed: this.processingFailed,
      segmentsStarted: this.segmentsStarted, segmentsCompleted: this.segmentsCompleted, quietSegments: this.quietSegments,
      clipsRendered: this.clipsRendered,
      lastFrameAgeMs: this.lastFrameAt === undefined ? null : Math.max(0, Date.now() - this.lastFrameAt),
      cameraSamples: this.lastSamples.map(({ cameraId, status, changedPercent }) =>
        ({ cameraId, status, motionPercent: Math.max(0, Math.min(100, changedPercent)) })), segmentsDiscarded: { ...this.segmentsDiscarded } };
  }

  private schedule(segment: Segment) {
    if (this.worker) {
      // Keep the oldest sealed interval. A burst may drop a raw interval
      // before evidence has been rendered and handed to the durable queue.
      if (this.waiting) { this.skippedSegments++; this.segmentsDiscarded.backlog++; }
      else this.waiting = segment;
      return;
    }
    this.worker = (async () => {
      let current: Segment | undefined = segment;
      while (current && !this.consent.signal.aborted) {
        try {
          await this.finishSegment(current);
        } catch {
          if (!this.consent.signal.aborted) { this.processingFailed = true; this.segmentsDiscarded.processing++; }
        }
        current = this.waiting;
        this.waiting = undefined;
      }
      this.worker = undefined;
    })();
  }

  get rendering() { return this.worker !== undefined; }

  async drain() {
    await this.worker;
    if (this.processingFailed) throw new Error("mosaic_monitoring_processing_failed");
  }

  private async finishSegment(segment: Segment) {
    const { config } = this;
    const start = segment.times[0]!;
    // Put the last observed sample inside the half-open evidence interval.
    const end = segment.times.at(-1)! + 1;
    if (end - start < 1_000) { this.segmentsDiscarded.gap++; return; }
    const moving = [...segment.peaks].filter(([, peak]) => peak.motion >= config.minimumMotionPercent);
    if (!moving.length) {
      this.quietSegments++;
      await this.recording.prune(end);
      return;
    }
    const allowed = async () => !this.consent.signal.aborted &&
      (!segment.confirmConsent || await segment.confirmConsent(this.consent.signal));
    if (!await allowed()) return;
    if (config.hasMediaCapacity && !await config.hasMediaCapacity()) {
      this.segmentsDiscarded.backlog++;
      return;
    }
    const video = await config.encodeSegment(segment.frames, segment.times);
    if (!await allowed()) return;
    this.consent.signal.throwIfAborted();
    const diskStarted = performance.now();
    await this.recording.append({
      windowId: config.layout.windowId, revision: config.layout.revision,
      startsAtMs: start, endsAtMs: end, eligibleCameraIds: [...segment.peaks.keys()],
    }, video, end);
    config.timing?.("segmentDisk", performance.now() - diskStarted);
    const items: Parameters<Config["onEvidence"]>[0][] = [];
    const remove = (item: Parameters<Config["onEvidence"]>[0]) => rm(path.dirname(item.evidence.image), { recursive: true, force: true });
    try {
      for (const [cameraId, peak] of moving) {
        this.consent.signal.throwIfAborted();
        const middle = Math.min(segment.frames.length - 2, Math.max(1, peak.frameIndex));
        const representativeAtMs = segment.times[middle]!;
        const snapshots = [0, middle, segment.frames.length - 1].map((index) => ({
          capturedAtMs: segment.times[index]!, jpeg: segment.frames[index]!,
        }));
        try {
          const evidence = await this.recording.use(cameraId, start, end, end, (recording) => config.renderer.render({
            layout: config.layout, cameraId, recording, startsAtMs: start, endsAtMs: end, representativeAtMs,
          }));
          const directory = path.dirname(evidence.image);
          if (!await allowed()) {
            await rm(directory, { recursive: true, force: true });
            return;
          }
          this.clipsRendered++;
          const item = { cameraId, startsAtMs: start, endsAtMs: end, representativeAtMs, snapshots,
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
        if (items.length === 8 && config.onSegment) {
          if (!await allowed()) return;
          await config.onSegment(items, this.consent.signal, allowed);
          await Promise.all(items.map(remove));
          items.length = 0;
          if (config.hasMediaCapacity && !await config.hasMediaCapacity()) {
            this.segmentsDiscarded.backlog++;
            return;
          }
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

import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { MosaicRecording } from "./evidence.js";

type Limits = { maximumAgeMs: number; maximumBytes: number; maximumSegments: number };
type Segment = { recording: MosaicRecording; bytes: number; readers: number };

/**
 * Owns completed segments for one authorized window and layout revision.
 * The capture producer must attest the complete interval before appending.
 * A reader holds the source until its individual evidence is rendered.
 */
export class MosaicRecordingBuffer {
  private readonly segments: Segment[] = [];
  private bytes = 0;
  private lastEndMs = 0;
  private busy = false;
  private closed = false;

  private constructor(private readonly directory: string, private readonly windowId: string,
    private readonly revision: string, private readonly allowedCameraIds: ReadonlySet<string>,
    private readonly limits: Limits) {}

  static async open(input: Limits & {
    root: string;
    restricted: boolean;
    windowId: string;
    revision: string;
    cameraIds: readonly string[];
  }) {
    const { maximumAgeMs, maximumBytes, maximumSegments } = input;
    const cameraIds = new Set(input.cameraIds);
    if (!input.restricted || !input.windowId || !input.revision || cameraIds.size < 1 || cameraIds.size > 24 ||
        cameraIds.size !== input.cameraIds.length || cameraIds.has("") ||
        ![maximumAgeMs, maximumBytes, maximumSegments].every((value) => Number.isSafeInteger(value) && value > 0)) {
      throw new Error("mosaic_buffer_invalid_configuration");
    }
    const directory = await mkdtemp(path.join(await realpath(input.root), "mosaic-ring-"));
    return new MosaicRecordingBuffer(directory, input.windowId, input.revision, cameraIds,
      { maximumAgeMs, maximumBytes, maximumSegments });
  }

  async append(input: Omit<MosaicRecording, "path">, video: Buffer, now: number) {
    if (this.closed || this.busy) throw new Error("mosaic_buffer_unavailable");
    const { windowId, revision, startsAtMs, endsAtMs, eligibleCameraIds } = structuredClone(input);
    if (windowId !== this.windowId || revision !== this.revision || !eligibleCameraIds.length ||
        new Set(eligibleCameraIds).size !== eligibleCameraIds.length ||
        eligibleCameraIds.some((id) => !this.allowedCameraIds.has(id)) ||
        ![startsAtMs, endsAtMs, now].every(Number.isSafeInteger) ||
        startsAtMs < 0 || endsAtMs <= startsAtMs || endsAtMs > now || now - startsAtMs >= this.limits.maximumAgeMs ||
        startsAtMs < this.lastEndMs ||
        !Buffer.isBuffer(video) || video.length < 1 || video.length > this.limits.maximumBytes) {
      throw new Error("mosaic_buffer_invalid_segment");
    }
    this.busy = true;
    try {
      await this.evict(now, video.length);

      const file = path.join(this.directory, randomUUID() + ".mp4");
      try {
        await writeFile(file, video, { flag: "wx", mode: 0o600 });
      } catch {
        await rm(file, { force: true });
        throw new Error("mosaic_buffer_write_failed");
      }
      this.segments.push({ recording: { path: file, windowId, revision, startsAtMs, endsAtMs, eligibleCameraIds },
        bytes: video.length, readers: 0 });
      this.bytes += video.length;
      this.lastEndMs = endsAtMs;
    } finally {
      this.busy = false;
    }
  }

  async prune(now: number) {
    if (this.closed || this.busy || !Number.isSafeInteger(now)) throw new Error("mosaic_buffer_unavailable");
    this.busy = true;
    try {
      await this.evict(now, 0);
    } finally {
      this.busy = false;
    }
  }

  private async evict(now: number, incomingBytes: number) {
    while (this.segments.length) {
      const oldest = this.segments[0]!;
      if (now - oldest.recording.startsAtMs < this.limits.maximumAgeMs &&
          this.bytes + incomingBytes <= this.limits.maximumBytes &&
          this.segments.length + Number(incomingBytes > 0) <= this.limits.maximumSegments) break;
      if (oldest.readers) throw new Error("mosaic_buffer_budget_in_use");
      await rm(oldest.recording.path, { force: true });
      this.segments.shift();
      this.bytes -= oldest.bytes;
    }
  }

  async use<T>(cameraId: string, startsAtMs: number, endsAtMs: number, now: number,
    render: (recording: MosaicRecording) => Promise<T>): Promise<T> {
    if (this.closed || this.busy || ![startsAtMs, endsAtMs, now].every(Number.isSafeInteger) ||
        startsAtMs >= endsAtMs || endsAtMs > now) throw new Error("mosaic_buffer_unavailable");
    const segment = this.segments.find(({ recording }) =>
      now - recording.startsAtMs < this.limits.maximumAgeMs &&
      recording.startsAtMs <= startsAtMs && recording.endsAtMs >= endsAtMs &&
      recording.eligibleCameraIds.includes(cameraId));
    if (!segment) throw new Error("mosaic_buffer_unverified_interval");
    segment.readers++;
    try {
      return await render(structuredClone(segment.recording));
    } finally {
      segment.readers--;
    }
  }

  async close() {
    if (this.busy || this.segments.some((segment) => segment.readers)) throw new Error("mosaic_buffer_busy");
    this.closed = true;
    await rm(this.directory, { recursive: true, force: true });
    this.segments.length = 0;
    this.bytes = 0;
  }
}

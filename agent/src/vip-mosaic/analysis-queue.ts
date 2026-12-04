import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { VipMosaicEvidenceBatch, VipMosaicInstallation } from "./installation.js";

export type VipMosaicQueuedBatch = {
  batchId: string;
  groupId: string;
  revision: string;
  events: {
    eventId: string;
    cameraId: string;
    startsAtMs: number;
    endsAtMs: number;
    frames: { capturedAtMs: number; path: string }[];
  }[];
};
type Stored = Omit<VipMosaicQueuedBatch, "events"> & {
  events: {
    eventId: string;
    cameraId: string;
    startsAtMs: number;
    endsAtMs: number;
    frames: { capturedAtMs: number; path: string; sha256: string }[];
  }[];
};

const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxPhotoBytes = 512 * 1024;
const maxBatchBytes = 2 * 1024 * 1024;

export class MosaicAnalysisQueue {
  private constructor(private readonly root: string, private readonly directory: string) {}

  static async open(input: { root: string; restricted: boolean }) {
    if (!input.restricted) throw new Error("vip_evidence_storage_unprotected");
    const root = await realpath(input.root);
    const directory = path.join(root, "mosaic-analysis");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    return new MosaicAnalysisQueue(root, directory);
  }

  async list() {
    const entries = await readdir(this.directory, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map(({ name }) => name.slice(0, -5)).filter((id) => idPattern.test(id)).sort();
  }

  async newestFirst() {
    const batches = await Promise.all((await this.list()).map(async (id) => {
      const file = await lstat(this.file(id)).catch(() => null);
      return { id, at: file?.isFile() ? file.mtimeMs : 0 };
    }));
    return batches.sort((a, b) => b.at - a.at).map(({ id }) => id);
  }

  private file(id: string) {
    if (!idPattern.test(id)) throw new Error("invalid_vip_batch_id");
    return path.join(this.directory, id + ".json");
  }

  private async image(file: string) {
    const resolved = await realpath(file);
    const relative = path.relative(this.root, resolved);
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error("vip_evidence_outside_queue");
    }
    const handle = await open(resolved, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size < 4 || stat.size > maxPhotoBytes) throw new Error("vip_evidence_invalid_size");
      const bytes = Buffer.allocUnsafe(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) throw new Error("vip_evidence_changed");
      const image = bytes.subarray(0, offset);
      return { image, sha256: createHash("sha256").update(image).digest("hex"), resolved };
    } finally {
      await handle.close();
    }
  }

  async stage(input: VipMosaicQueuedBatch) {
    const { batchId, groupId, revision, events } = input;
    const file = this.file(batchId);
    if (events.length < 1 || events.length > 12 || !idPattern.test(groupId) || !idPattern.test(revision)) {
      throw new Error("invalid_vip_queued_batch");
    }
    const eventIds = new Set(events.map(({ eventId }) => eventId));
    const cameraIds = new Set(events.map(({ cameraId }) => cameraId));
    if (eventIds.size !== events.length || cameraIds.size !== events.length) throw new Error("invalid_vip_queued_batch");
    const saved: Stored = { batchId, groupId, revision, events: [] };
    let totalBytes = 0;
    let frameCount = 0;
    for (const { eventId, cameraId, startsAtMs, endsAtMs, frames } of events) {
      if (!idPattern.test(eventId) || !idPattern.test(cameraId) || frames.length < 1 || frames.length > 3 ||
          !Number.isSafeInteger(startsAtMs) || !Number.isSafeInteger(endsAtMs) || startsAtMs < 1 ||
          endsAtMs <= startsAtMs || endsAtMs - startsAtMs > 310_000) {
        throw new Error("invalid_vip_queued_batch");
      }
      const entries: Stored["events"][number]["frames"] = [];
      let last = 0;
      for (const frame of frames) {
        if (!Number.isSafeInteger(frame.capturedAtMs) || frame.capturedAtMs <= last ||
            frame.capturedAtMs < startsAtMs || frame.capturedAtMs > endsAtMs) throw new Error("invalid_vip_queued_batch");
        last = frame.capturedAtMs;
        const { image, sha256, resolved } = await this.image(frame.path);
        if (image[0] !== 0xff || image[1] !== 0xd8 || image.at(-2) !== 0xff || image.at(-1) !== 0xd9) {
          throw new Error("vip_invalid_evidence");
        }
        if (++frameCount > 24 || (totalBytes += image.length) > maxBatchBytes) throw new Error("vip_evidence_over_limit");
        entries.push({ path: resolved, capturedAtMs: frame.capturedAtMs, sha256 });
      }
      saved.events.push({ eventId, cameraId, startsAtMs, endsAtMs, frames: entries });
    }

    const content = JSON.stringify(saved);
    const temporary = path.join(this.directory, randomUUID() + ".tmp");
    try {
      await writeFile(temporary, content, { flag: "wx", mode: 0o600, flush: true });
      await link(temporary, file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    } finally {
      await rm(temporary, { force: true });
    }
    if (await readFile(file, "utf8") !== content) throw new Error("vip_queued_batch_conflict");
  }

  async complete(id: string) {
    await rm(this.file(id), { force: true });
  }

  async submit(id: string, installation: Pick<VipMosaicInstallation, "submitEvidence">, signal?: AbortSignal) {
    const file = this.file(id);
    const saved = JSON.parse(await readFile(file, "utf8")) as Stored;
    if (saved.batchId !== id || !Array.isArray(saved.events) || saved.events.length < 1 || saved.events.length > 12) {
      throw new Error("invalid_vip_queued_batch");
    }
    const { batchId, groupId, revision } = saved;
    const payload: VipMosaicEvidenceBatch = { batchId, groupId, revision, events: [] };
    let totalBytes = 0;
    let frameCount = 0;
    for (const { eventId, cameraId, startsAtMs, endsAtMs, frames } of saved.events) {
      if (!Array.isArray(frames) || frames.length < 1 || frames.length > 3) throw new Error("invalid_vip_queued_batch");
      const event: VipMosaicEvidenceBatch["events"][number] = { eventId, cameraId, startsAtMs, endsAtMs, frames: [] };
      for (const frame of frames) {
        signal?.throwIfAborted();
        const { image, sha256 } = await this.image(frame.path);
        if (sha256 !== frame.sha256) throw new Error("vip_evidence_changed");
        if (++frameCount > 24 || (totalBytes += image.length) > maxBatchBytes) throw new Error("vip_evidence_over_limit");
        event.frames.push({ capturedAtMs: frame.capturedAtMs, imageBase64: image.toString("base64") });
      }
      payload.events.push(event);
    }
    // Keep the manifest and source media available for media/event delivery.
    return installation.submitEvidence(payload, signal);
  }
}

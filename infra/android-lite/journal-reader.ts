/**
 * Linux sidecar for the existing Agent's closed-segment journal. Read-only.
 * A chained observation is neither an independent clock nor a release permit.
 * Treat the cursor as private, trusted local state. Advance only after the
 * bytes are durably staged or verified in the archive. It does not authorize any camera or path.
 */
import { createHash } from "node:crypto";
import { constants as fs, type BigIntStats } from "node:fs";
import { lstat, open, opendir, type FileHandle } from "node:fs/promises";
import path from "node:path";

export type JournalOptions = {
  /** Absolute .../clip-buffer in the isolated, authorized Agent installation. */
  root: string;
  cameraIds: readonly string[];
  cameraId: string;
  cursor?: string | null;
  limit?: number;
  usage?: (bytes:number,files:number)=>void;
};

export type ClosedSegment = {
  cameraId: string;
  epoch: string;
  sequence: number;
  name: string;
  sha256: string;
  bytes: number;
  mtimeNs: string;
  body: Buffer;
  observedMs: number;
  relativeStartUs: number;
  relativeEndUs: number;
  digest: string;
  previous: string;
  cursor: string;
  continuity: "start" | "next" | "gap" | "overlap" | "restart";
  independentCivilProof: false;
};

type Anchor = { wallMs: number; monoUs: number };
type Row = Pick<ClosedSegment, "cameraId" | "epoch" | "sequence" | "bytes" | "digest" |
  "previous" | "relativeStartUs" | "relativeEndUs" | "independentCivilProof"> & {
  kind: string; segment: string; generationSha256: string;
  spawnObserved: Anchor; closeObserved: Anchor; hashObserved: Anchor;
};

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const ZERO = "0".repeat(64);
const MAX_JOURNAL = 64 * 1024 * 1024;
const MAX_SEGMENT = 32 * 1024 * 1024;
const MAX_ROW = 1536;
const sha = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");
const number = (v: number) => Number.isSafeInteger(v) && v >= 0;
const identity = (s: BigIntStats) => [s.dev, s.ino].join("/");
const fingerprint = (s: BigIntStats) => [identity(s), s.size, s.mtimeNs, s.ctimeNs].join("/");
const flags = fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK;
const address = (dir: FileHandle) => "/proc/self/fd/" + dir.fd;

class JournalError extends Error {}
function requireValid(test: unknown, reason: string): asserts test {
  if (!test) throw new JournalError("lite_journal_" + reason);
}

// Linux openat-style traversal. All variable components following a pinned fd
// are single, validated names. No following symlinks, including in root.
async function openCamera(root: string, camera: string) {
  let fd = await open("/", flags | fs.O_DIRECTORY);
  try {
    for (const part of [...root.slice(1).split("/"), camera]) {
      const parent = fd;
      fd = await open(address(parent) + "/" + part, flags | fs.O_DIRECTORY);
      await parent.close();
    }
    return fd;
  } catch (error) {
    await fd.close();
    throw error;
  }
}

async function readExactly(fd: FileHandle, start: number, size: number) {
  const data = Buffer.alloc(size);
  let pos = 0;
  while (pos < size) {
    const { bytesRead } = await fd.read(data, pos, size - pos, start + pos);
    requireValid(bytesRead > 0, "short_read");
    pos += bytesRead;
  }
  return data;
}

function anchor(v: Anchor) {
  requireValid(v && number(v.wallMs) && v.wallMs > 0 && number(v.monoUs), "clock");
  return { wallMs: v.wallMs, monoUs: v.monoUs };
}
function checkClock(a: Anchor, b: Anchor) {
  const delta = b.monoUs - a.monoUs;
  requireValid(delta >= 0 && b.wallMs >= a.wallMs &&
    Math.abs((b.wallMs - a.wallMs) * 1000 - delta) <= 250000, "clock");
}

// Rebuild the producer's exact key order, rejecting dupes, additions, alternate
// encodings and incorrect digest/filename, even if parsed JSON looks valid.
function parseRow(raw: string, cameraId: string, epoch: string) {
  const r = JSON.parse(raw) as Row;
  const { sequence, segment, relativeStartUs, relativeEndUs, bytes, generationSha256, previous } = r;
  requireValid(number(sequence) && sequence <= 999999 && typeof segment === "string" &&
    /^[0-9]{13}-[0-9]{6}\.ts$/.test(segment) &&
    segment.slice(14, 20) === String(sequence).padStart(6, "0"), "sequence");
  requireValid(number(relativeStartUs) && number(relativeEndUs) && relativeEndUs < 1e15 &&
    relativeEndUs > relativeStartUs && relativeEndUs - relativeStartUs <= 60000000, "interval");
  requireValid(number(bytes) && bytes >= 752 && bytes <= MAX_SEGMENT &&
    typeof generationSha256 === "string" && hex.test(generationSha256) &&
    typeof previous === "string" && hex.test(previous), "metadata");
  const spawnObserved = anchor(r.spawnObserved), closeObserved = anchor(r.closeObserved);
  const hashObserved = anchor(r.hashObserved);
  checkClock(closeObserved, hashObserved);
  requireValid(hashObserved.monoUs - closeObserved.monoUs <= 10000000, "clock");
  const payload = { kind: "rubi_segment_close_observation_v1", cameraId, epoch, sequence, segment,
    relativeStartUs, relativeEndUs, spawnObserved, closeObserved, hashObserved, bytes,
    generationSha256, previous, independentCivilProof: false as const };
  const digest = sha(JSON.stringify(payload));
  requireValid(JSON.stringify({ ...payload, digest }) === raw, "integrity");
  return { ...payload, digest };
}

function continuity(row: Row, prev: Row | null, restart: boolean): ClosedSegment["continuity"] {
  if (!prev) {
    requireValid(row.sequence === 0 && row.previous === ZERO, "origin");
    checkClock(row.spawnObserved, row.closeObserved);
    return restart ? "restart" : "start";
  }
  requireValid(row.sequence === prev.sequence + 1 && row.previous === prev.digest &&
    row.segment.slice(0, 13) === prev.segment.slice(0, 13) &&
    row.spawnObserved.wallMs === prev.spawnObserved.wallMs &&
    row.spawnObserved.monoUs === prev.spawnObserved.monoUs &&
    row.relativeStartUs >= prev.relativeStartUs, "chain");
  checkClock(prev.closeObserved, row.closeObserved);
  if (row.relativeStartUs > prev.relativeEndUs) return "gap";
  if (row.relativeStartUs < prev.relativeEndUs) return "overlap";
  return "next";
}

async function media(camera: FileHandle, uid: bigint, row: Row) {
  const file = address(camera) + "/" + row.segment;
  const before = await lstat(file, { bigint: true });
  requireValid(before.isFile() && before.uid === uid && before.nlink === 1n &&
    (before.mode & 0o022n) === 0n && Number(before.size) === row.bytes, "source");
  const fd = await open(file, flags);
  try {
    const stamp = fingerprint(before);
    requireValid(fingerprint(await fd.stat({ bigint: true })) === stamp, "changed");
    const body = await readExactly(fd, 0, row.bytes);
    requireValid(sha(body) === row.generationSha256 &&
      fingerprint(await fd.stat({ bigint: true })) === stamp &&
      fingerprint(await lstat(file, { bigint: true })) === stamp, "changed");
    return { body, mtimeNs: String(before.mtimeNs) };
  } finally { await fd.close(); }
}

type Epoch = { id: string; prefix: string; file: string; stat: BigIntStats };
async function line(fd: FileHandle, pos: number, size: number) {
  const data = await readExactly(fd, pos, Math.min(size - pos, MAX_ROW));
  const end = data.indexOf(10);
  if (end === -1) {
    requireValid(data.length < MAX_ROW, "oversized");
    return null;
  }
  return { raw: data.toString("utf8", 0, end), next: pos + end + 1 };
}

async function collect(journal: FileHandle, uid: bigint, cameraId: string, usage:JournalOptions["usage"]) {
  const list: Epoch[] = [];
  let total = 0, count = 0, pending: bigint | undefined;
  for await (const item of await opendir(address(journal))) {
    const id = item.name.slice(0, -6);
    requireValid(++count <= 2048 && item.isFile() && uuid.test(id) &&
      item.name === id + ".jsonl", "entry");
    const file = address(journal) + "/" + item.name;
    const fd = await open(file, flags);
    try {
      const stat = await fd.stat({ bigint: true });
      total += Number(stat.size);
      requireValid(stat.isFile() && stat.uid === uid && stat.nlink === 1n &&
        (stat.mode & 0o777n) === 0o600n && total <= MAX_JOURNAL, "entry");
      const first = await line(fd, 0, Number(stat.size));
      if (!first) {
        requireValid(pending === undefined, "partial");
        pending = stat.mtimeNs;
        continue;
      }
      const row = parseRow(first.raw, cameraId, id);
      continuity(row, null, false);
      list.push({ id, file, stat, prefix: row.segment.slice(0, 13) });
    } finally { await fd.close(); }
  }
  usage?.(total,count);
  list.sort((a, b) => a.prefix.localeCompare(b.prefix));
  for (const [i, epoch] of list.entries()) {
    requireValid(!i || list[i - 1].prefix < epoch.prefix, "duplicate");
    requireValid(pending === undefined || epoch.stat.mtimeNs < pending, "partial");
  }
  return list;
}

// Re-read only the checkpoint row, never its old video. Bind the cursor to
// both cameras, the filesystem, earlier immutable journals, and the exact row.
function checkpoint(scope: string, epoch: Epoch, offset: number, row: Row) {
  return JSON.stringify([1, scope, epoch.id, identity(epoch.stat), offset, row.digest]);
}

async function* read(options: JournalOptions, camera: FileHandle, journal: FileHandle,
                     limit: number, scope: string, uid: bigint): AsyncGenerator<ClosedSegment> {
  const { cameraId, cursor } = options;
  const entries = await collect(journal, uid, cameraId, options.usage);
  requireValid(cursor == null || (typeof cursor === "string" && cursor.length <= 512), "cursor");
  const saved = cursor == null ? null : JSON.parse(cursor);
  requireValid(cursor == null || (Array.isArray(saved) && saved.length === 6 &&
    saved[0] === 1 && number(saved[4]) && saved[4] < MAX_JOURNAL), "cursor");
  const start = saved ? entries.findIndex(e => e.id === saved[2]) : 0;
  requireValid(start >= 0, "cursor");
  for (const [i, entry] of entries.entries()) {
    const { file, stat, id } = entry;
    if (i >= start) {
      const fd = await open(file, flags);
      try {
        const size = Number(stat.size);
        let resume = i === start && !!saved;
        let pos = resume ? saved[4] as number : 0;
        requireValid(pos < size, "cursor");
        let prev: Row | null = null;
        while (pos < size) {
          const current = await fd.stat({ bigint: true });
          requireValid(identity(current) === identity(stat) && current.size >= stat.size &&
            current.nlink === 1n && current.uid === uid && (current.mode & 0o777n) === 0o600n &&
            (current.size !== stat.size || fingerprint(current) === fingerprint(stat)), "changed");
          const result = await line(fd, pos, size);
          if (!result) {
            requireValid(!resume && i === entries.length - 1, "partial");
            return; // Concurrent append. No cursor, media or coverage for the incomplete row.
          }
          const row = parseRow(result.raw, cameraId, id);
          const next = checkpoint(scope, entry, pos, row);
          if (resume) {
            requireValid(next === cursor, "cursor");
            resume = false;
          } else {
            const status = continuity(row, prev, i > 0);
            const source = await media(camera, uid, row);
            const named = await lstat(file, { bigint: true });
            requireValid(identity(named) === identity(stat) && named.nlink === 1n &&
              named.uid === uid && (named.mode & 0o777n) === 0o600n &&
              (named.size > stat.size || fingerprint(named) === fingerprint(stat)), "changed");
            yield { cameraId, epoch: id, sequence: row.sequence, name: row.segment,
              sha256: row.generationSha256, bytes: row.bytes, ...source, observedMs: row.closeObserved.wallMs,
              relativeStartUs: row.relativeStartUs, relativeEndUs: row.relativeEndUs, digest: row.digest,
              previous: row.previous, cursor: next, continuity: status, independentCivilProof: false };
            if (--limit === 0) return;
          }
          prev = row;
          pos = result.next;
        }
      } finally { await fd.close(); }
    }
    // Do not skip a late append to a previous epoch during a concurrent restart.
    if (i + 1 < entries.length) {
      requireValid(fingerprint(await lstat(file, { bigint: true })) === fingerprint(stat), "changed");
    }
    scope = sha(scope + "/" + id + "/" + fingerprint(stat));
  }
}

/** Yields only closed, unchanged original bytes. Caller owns the returned
 * buffer and must consume it with backpressure. No cleanup or capture here. */
export async function* readClosedSegments(options: JournalOptions): AsyncGenerator<ClosedSegment> {
  const { root, cameraIds, cameraId, limit = 64 } = options;
  requireValid(process.platform === "linux" && typeof root === "string" && path.isAbsolute(root) &&
    root !== "/" && path.resolve(root) === root && Array.isArray(cameraIds) &&
    cameraIds.length === 2 && Array.from(cameraIds).every(id => typeof id === "string" && uuid.test(id)) &&
    cameraIds[0] !== cameraIds[1] && cameraIds.includes(cameraId) &&
    number(limit) && limit >= 1 && limit <= 1024, "scope");
  const snapshot = { ...options, cameraIds: [...cameraIds] };
  try {
    const camera = await openCamera(root, cameraId);
    try {
      const parent = await camera.stat({ bigint: true });
      requireValid((parent.mode & 0o022n) === 0n, "directory");
      const journal = await open(address(camera) + "/.rubi-closure-v1", flags | fs.O_DIRECTORY);
      try {
        const dir = await journal.stat({ bigint: true });
        requireValid(dir.uid === parent.uid && (dir.mode & 0o777n) === 0o700n, "directory");
        const scope = sha(JSON.stringify([root, identity(parent), identity(dir), snapshot.cameraIds, cameraId]));
        yield* read(snapshot, camera, journal, limit, scope, parent.uid);
      } finally { await journal.close(); }
    } finally { await camera.close(); }
  } catch (error) {
    if (error instanceof JournalError) throw error;
    throw new JournalError("lite_journal_unavailable");
  }
}

import { statfs } from "node:fs/promises";
import { closedSegmentsV103 } from "./timeline-segment-timing.js";

const GIB = 1024 ** 3;
const STANDARD_SEGMENT_NAME = /^\d{13}-\d{6}\.ts$/i;

/**
 * Preserve the shared VM's operating space BEFORE writing another pinned copy.
 * Use 20% of the filesystem (up to 20 GiB), with a 2 GiB minimum for small
 * hosts. This is a reserve for ALL services on the filesystem, not a video
 * storage quota. Never delete existing evidence to satisfy it.
 */
export function pinnedSpaceReserveV103(filesystemTotalBytes: number): number {
  if (!Number.isFinite(filesystemTotalBytes) || filesystemTotalBytes <= 0) {
    throw new Error("pinning_disk_total_unavailable");
  }
  return Math.min(20 * GIB, Math.max(2 * GIB, filesystemTotalBytes * 0.20));
}

export function mayCopyPinnedSegmentV103(input: {
  filesystemTotalBytes: number;
  filesystemAvailableBytes: number;
  segmentBytes: number;
}): boolean {
  const total = input.filesystemTotalBytes;
  const free = input.filesystemAvailableBytes;
  const bytes = input.segmentBytes;
  if (![total, free, bytes].every(Number.isFinite) || total <= 0 ||
      free < 0 || bytes <= 0) return false;
  return free - bytes >= pinnedSpaceReserveV103(total);
}

export async function requirePinnedWriteReserveV103(
  directory: string, segmentBytes: number,
): Promise<void> {
  // statfs failure is fail-closed for video copies, not a reason to prune.
  const fs = await statfs(directory);
  if (!mayCopyPinnedSegmentV103({
    filesystemTotalBytes: Number(fs.blocks) * Number(fs.bsize),
    filesystemAvailableBytes: Number(fs.bavail) * Number(fs.bsize),
    segmentBytes,
  })) {
    throw new Error("pinning_disk_reserve_exhausted");
  }
}

/**
 * Do not pin the live segment currently being written by FFmpeg.
 * The 1.0.3 ring filenames are runTimestamp-segmentIndex.ts. A segment
 * is safely closed only once a newer segment/run has appeared. Legacy
 * filenames remain on the old path until the format can be verified.
 */
export function closedPinningSourcesV103<T extends {
  path: string; name: string; bytes: number; startedAt: number; modifiedAt: number;
}>(segments: T[], fileNames: string[]): T[] {
  const closed = new Set(closedSegmentsV103(segments, fileNames).map(s => s.name));
  return segments.filter(s => !STANDARD_SEGMENT_NAME.test(s.name) || closed.has(s.name));
}

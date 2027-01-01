import { readdir, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { receiptHoldForEvidenceRoot } from "./receipt-evidence-hold.js";
import { v104RtspContinuityEnabled } from "../v104/rtsp-continuity.js";
import { deferOrRemember } from "./event-preroll.js";

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const EVENT_RESERVE_BYTES = 2 * GB;
const MIN_FREE_RESERVE_BYTES = 4 * GB;
const DEFAULT_VIDEO_CAP_BYTES = 8 * GB;
const MIN_VIDEO_BUDGET_BYTES = 512 * MB;
// Do not let already-pinned evidence monopolize the soft video budget
// and erase the live source ring before a new incident can create its clip.
const LIVE_TIMELINE_GUARD_MS = 8 * 60_000;
const LIVE_TIMELINE_FREE_FLOOR = 6 * GB;

export function shouldPreserveLiveTimelineV104(input: {
  kind: "timeline" | "evidence";
  modifiedAtMs: number;
  nowMs: number;
  filesystemFreeBytes: number;
  emergencyPrune: boolean;
}) {
  return v104RtspContinuityEnabled() &&
    !input.emergencyPrune &&
    input.kind === "timeline" &&
    Number.isFinite(input.filesystemFreeBytes) &&
    input.filesystemFreeBytes >= LIVE_TIMELINE_FREE_FLOOR &&
    input.modifiedAtMs >= input.nowMs - LIVE_TIMELINE_GUARD_MS;
}

/**
 * Windows FFmpeg may still hold an MPEG-TS file when global pruning reaches
 * it. Bun/Windows reports EBUSY (occasionally EPERM or EACCES). Defer this
 * file and retry on the next cycle instead of crashing the Agent service.
 *
 * The frozen 1.0.3 entrypoint retains its original error behavior.
 */
export async function removeVideoFileWithoutCrashingV104(
  filePath: string,
  remove: typeof rm = rm,
): Promise<boolean> {
  try {
    await remove(filePath, { force: true });
    return true;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
    if (v104RtspContinuityEnabled() &&
      (code === "EBUSY" || code === "EPERM" || code === "EACCES")) {
      return false;
    }
    throw error;
  }
}

const runtimeProtectedPaths = new Map<string, number>();

export function protectVideoFiles(paths: string[]) {
  const unique = [...new Set(paths.map((value) => path.resolve(value)))];
  for (const file of unique) {
    runtimeProtectedPaths.set(file, (runtimeProtectedPaths.get(file) ?? 0) + 1);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const file of unique) {
      const remaining = (runtimeProtectedPaths.get(file) ?? 1) - 1;
      if (remaining <= 0) runtimeProtectedPaths.delete(file);
      else runtimeProtectedPaths.set(file, remaining);
    }
  };
}

export function isPersistentPinningDirectoryV103(
  directory: string,
  kind: "timeline" | "evidence",
) {
  return (
    kind === "evidence" &&
    path.basename(directory).toLowerCase().endsWith(".pinning")
  );
}

export type VideoDiskFile = {
  path: string;
  bytes: number;
  mtimeMs: number;
  cameraId: string;
  kind: "timeline" | "evidence";
  protected: boolean;
  persistentPinning: boolean;
  receiptHeld: boolean;
};

async function scanVideoTree(root: string, kind: VideoDiskFile["kind"]) {
  const files: VideoDiskFile[] = [];
  const walk = async (
    current: string,
    cameraId: string | null,
    inheritedProtected = false,
    inheritedPersistentPinning = false,
    inheritedReceiptHold = false,
  ) => {
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); }
    catch { return; }

    let protectedHere = inheritedProtected;
    const receiptHeldHere = inheritedReceiptHold ||
      (kind === "evidence" && cameraId !== null && path.dirname(current) === root && await receiptHoldForEvidenceRoot(current));
    const persistentPinningHere =
      inheritedPersistentPinning ||
      isPersistentPinningDirectoryV103(current, kind);

    if (kind === "evidence" && current.endsWith(".sources")) {
      try {
        const lock = await stat(path.join(current, ".building"));
        protectedHere = Boolean(lock);
      } catch { /* fontes ociosas podem ser podadas sob pressão */ }
    }

    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(
          full,
          cameraId ?? entry.name,
          protectedHere,
          persistentPinningHere,
          receiptHeldHere,
        );
        continue;
      }
      if (!entry.isFile() || !(/\.(?:ts|mp4)$/i.test(entry.name))) continue;
      try {
        const s = await stat(full);
        files.push({
          path: full,
          bytes: s.size,
          mtimeMs: s.mtimeMs,
          cameraId: cameraId ?? "unknown",
          kind,
          protected:
            protectedHere || receiptHeldHere ||
            runtimeProtectedPaths.has(path.resolve(full)),
          persistentPinning: persistentPinningHere,
          receiptHeld: receiptHeldHere,
        });
      } catch { /* removido em paralelo */ }
    }
  };
  await walk(root, null);
  return files;
}

async function walkFiles(dataRoot: string) {
  const [timeline, evidence] = await Promise.all([
    scanVideoTree(path.join(dataRoot, "clip-buffer"), "timeline"),
    scanVideoTree(path.join(dataRoot, "event-video-evidence"), "evidence"),
  ]);
  return [...timeline, ...evidence];
}

/**
 * Um único orçamento de vídeo para todo o Agent.
 *
 * A fila de acontecimentos fica fora deste orçamento e tem prioridade. Em
 * pressão de disco removemos ring-buffer primeiro; só depois evidências de
 * vídeo, que continuam sendo menos importantes que o recibo/fotos do evento.
 *
 * 1.0.3: fontes em *.pinning são uma extensão durável da fila. Elas não podem
 * ser podadas pelo relógio nem pelo orçamento normal depois de um reboot. Só
 * cedem espaço no último estágio de ENOSPC, quando preservar a fila/fotos é
 * mais importante que preservar vídeo ainda não enviado.
 */
export class GlobalVideoDiskBudget {
  private pruning: Promise<void> | null = null;
  private timelineEvictionsTotal = 0;
  private evidenceEvictionsTotal = 0;
  private persistentPinningEvictionsTotal = 0;

  constructor(
    private readonly dataRoot: string,
    private readonly readFilesystem: (root: string) => Promise<{ bavail: number; bsize: number; blocks: number }> = statfs,
  ) {}

  private async limits() {
    const configuredGb = Number(process.env.MONITORIA_VIDEO_BUFFER_MAX_GB ?? "");
    let filesystemFree = 20 * GB;
    let filesystemTotal = 100 * GB;
    try {
      const fs = await this.readFilesystem(this.dataRoot);
      filesystemFree = Number(fs.bavail) * Number(fs.bsize);
      filesystemTotal = Number(fs.blocks) * Number(fs.bsize);
    } catch { /* fallback seguro */ }

    const hardCap = Number.isFinite(configuredGb) && configuredGb > 0
      ? configuredGb * GB
      : DEFAULT_VIDEO_CAP_BYTES;
    const freeReserve = Math.max(MIN_FREE_RESERVE_BYTES, filesystemTotal * 0.05, EVENT_RESERVE_BYTES);
    const adaptiveCap = Math.max(MIN_VIDEO_BUDGET_BYTES, filesystemTotal * 0.08);

    return {
      hardCap,
      adaptiveCap,
      freeReserve,
      filesystemFree,
    };
  }

  // Below the usual 6 GiB free-space guard, account for actual recent TS
  // bytes without reducing the queue reserve or raising the hard cap.
  private effectiveBudget(
    limits: { hardCap: number; adaptiveCap: number; filesystemFree: number; freeReserve: number },
    total: number, files: VideoDiskFile[], now: number, emergency: boolean,
  ) {
    const pressure = Math.max(0, total + limits.filesystemFree - limits.freeReserve);
    const base = Math.max(0, Math.min(limits.hardCap, limits.adaptiveCap, pressure));
    if (emergency || process.platform !== "linux" || !v104RtspContinuityEnabled() ||
        process.env.MONITORIA_CLOUD_LIVE_HEADROOM !== "1" ||
        limits.filesystemFree >= LIVE_TIMELINE_FREE_FLOOR) return base;

    const recent = files.reduce((sum, file) =>
      file.kind === "timeline" && file.mtimeMs >= now - LIVE_TIMELINE_GUARD_MS &&
      file.mtimeMs <= now ? sum + file.bytes : sum, 0);
    // Accepted sources cannot be reclaimed by normal pruning. If they already
    // exceed the adaptive target, adding live bytes to that smaller target
    // would still evict the new ring on every pass. Account for those existing
    // bytes only on an explicitly scoped, single-camera Linux installation.
    const scope = process.env.MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID;
    const scoped = recent > 0 && limits.filesystemFree >= limits.freeReserve + 64 * MB &&
      scope && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(scope) &&
      files.every(file => file.cameraId === scope);
    // Count non-reclaimable evidence once, including MP4s under a
    // receipt hold. Otherwise a protected clip can erase the live ring.
    // Never extend a reservation based on unprotected historical MP4s.
    const pinned = scoped ? files.reduce((sum, file) =>
      file.persistentPinning || (file.kind === "evidence" && file.protected)
        ? sum + file.bytes : sum, 0) : 0;
    // Growing the volume past 6400 MiB raises its 8% target above 512 MiB.
    // In that case only cover a verified, single-camera footprint. Do not
    // add a blanket allowance on top of the larger adaptive budget.
    const expanded = limits.adaptiveCap > MIN_VIDEO_BUDGET_BYTES;
    if (expanded && (!scoped || !pinned)) return base;
    const occupied = expanded ? pinned : Math.max(base, pinned);
    return Math.max(base, Math.min(
      limits.hardCap, pressure - 64 * MB, occupied + Math.min(recent, 64 * MB),
    ));
  }

  async prune(
    timelineKeepAfterMs: number,
    evidenceKeepAfterMs = Number.NEGATIVE_INFINITY,
    allowEvidencePressureEviction = true,
    allowPersistentPinningEviction = false,
  ) {
    if (this.pruning) return this.pruning;
    this.pruning = this.doPrune(
      timelineKeepAfterMs,
      evidenceKeepAfterMs,
      allowEvidencePressureEviction,
      allowPersistentPinningEviction,
    ).finally(() => { this.pruning = null; });
    return this.pruning;
  }

  private async removeFile(file: VideoDiskFile): Promise<boolean> {
    // Recheck the scoped hold at the removal boundary: a scan is not a
    // receipt and a newly protected camera must not be evicted by a stale list.
    if (file.kind === "evidence" && (file.receiptHeld || await receiptHoldForEvidenceRoot(
      path.join(this.dataRoot, "event-video-evidence", file.cameraId)
    ))) return false;
    // A pin worker or a clip builder can acquire a TS while the filesystem
    // probe is pending. The earlier scan does not cover that interval.
    // Keep this check synchronous with the unlink request. A skipped file
    // remains charged and can be reconsidered after the last reader leaves.
    if (file.kind === "timeline" && process.platform === "linux" &&
        v104RtspContinuityEnabled() && process.env.MONITORIA_CLOUD_LIVE_HEADROOM === "1" &&
        process.env.MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID === file.cameraId &&
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(file.cameraId) &&
        runtimeProtectedPaths.has(path.resolve(file.path))) return false;
    const removed = await removeVideoFileWithoutCrashingV104(file.path);
    // Locked files remain on disk and remain counted in the budget.
    // Never claim to have recovered space that Windows did not release.
    if (!removed) return false;
    if (file.kind === "evidence") this.evidenceEvictionsTotal += 1;
    else this.timelineEvictionsTotal += 1;
    if (file.persistentPinning) this.persistentPinningEvictionsTotal += 1;
    if (file.kind === "evidence" && file.path.toLowerCase().endsWith(".mp4")) {
      await removeVideoFileWithoutCrashingV104(`${file.path}.json`);
    }
    return true;
  }

  private async doPrune(
    timelineKeepAfterMs: number,
    evidenceKeepAfterMs: number,
    allowEvidencePressureEviction: boolean,
    allowPersistentPinningEviction: boolean,
  ) {
    const files = await walkFiles(this.dataRoot);
    const limits = await this.limits();
    const pruneNowMs = Date.now();
    const emergencyPrune = !Number.isFinite(timelineKeepAfterMs);
    const perCamera = new Map<string, number>();
    for (const f of files) perCamera.set(f.cameraId, (perCamera.get(f.cameraId) ?? 0) + f.bytes);

    let total = files.reduce((sum, f) => sum + f.bytes, 0);
    const expired = files
      .filter((file) => {
        if (file.protected) return false;
        if (file.persistentPinning && !allowPersistentPinningEviction) return false;
        if (file.kind === "timeline") return file.mtimeMs < timelineKeepAfterMs;
        return Number.isFinite(evidenceKeepAfterMs) && file.mtimeMs < evidenceKeepAfterMs;
      })
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "timeline" ? -1 : 1;
        if (a.persistentPinning !== b.persistentPinning) {
          return a.persistentPinning ? 1 : -1;
        }
        return a.mtimeMs - b.mtimeMs;
      });

    for (const file of expired) {
      if (!(await this.removeFile(file))) continue;
      total -= file.bytes;
      perCamera.set(file.cameraId, Math.max(0, (perCamera.get(file.cameraId) ?? 0) - file.bytes));
    }

    // O limite efetivo considera o espaço que será recuperado pela própria
    // poda. Se o filesystem já caiu abaixo da reserva de eventos, o orçamento
    // de vídeo pode chegar a ZERO — nunca forçamos 512 MB de vídeo enquanto
    // a fila durável de acontecimentos precisa de espaço.
    const targetVideoBytes = this.effectiveBudget(
      limits, total, files, pruneNowMs, emergencyPrune,
    );

    if (total <= targetVideoBytes) return;

    // Sob pressão, ring-buffer é descartado antes de uma prova já fixada.
    // *.pinning só entra nesta lista quando o chamador marca explicitamente o
    // último estágio de emergência.
    const remaining = files
      .filter((file) =>
        !file.protected &&
        !shouldPreserveLiveTimelineV104({
          kind: file.kind,
          modifiedAtMs: file.mtimeMs,
          nowMs: pruneNowMs,
          filesystemFreeBytes: limits.filesystemFree,
          emergencyPrune,
        }) &&
        (!file.persistentPinning || allowPersistentPinningEviction) &&
        !expired.some((x) => x.path === file.path) &&
        (allowEvidencePressureEviction || file.kind === "timeline")
      )
      .sort((left, right) => {
        if (left.kind !== right.kind) return left.kind === "timeline" ? -1 : 1;
        if (left.persistentPinning !== right.persistentPinning) {
          return left.persistentPinning ? 1 : -1;
        }
        return left.mtimeMs - right.mtimeMs;
      });

    const preroll = !emergencyPrune && process.env.MONITORIA_CLOUD_EVENT_PREROLL &&
      perCamera.size === 1 && limits.filesystemFree >= EVENT_RESERVE_BYTES + 64 * MB &&
      limits.filesystemFree < limits.freeReserve + 64 * MB;
    let deferredTimeline = false;
    while (total > targetVideoBytes && remaining.length) {
      const preferredKind = remaining.some((f) => f.kind === "timeline") ? "timeline" : "evidence";
      // Still process later closed segments, but never trade a deferred TS for evidence.
      if (deferredTimeline && preferredKind === "evidence") break;
      let targetCamera: string | null = null;
      let targetBytes = -1;
      for (const [cameraId, bytes] of perCamera) {
        if (bytes > targetBytes && remaining.some((f) => f.cameraId === cameraId && f.kind === preferredKind)) {
          targetCamera = cameraId;
          targetBytes = bytes;
        }
      }
      let index = remaining.findIndex((f) => f.kind === preferredKind && f.cameraId === targetCamera);
      if (index < 0) index = remaining.findIndex((f) => f.kind === preferredKind);
      const [file] = index >= 0 ? remaining.splice(index, 1) : remaining.splice(0, 1);
      if (!file) break;
      if (preroll && file.kind === "timeline" && await deferOrRemember(this.dataRoot,file)) {
        deferredTimeline = true;
        continue;
      }
      if (!(await this.removeFile(file))) continue;
      total -= file.bytes;
      perCamera.set(file.cameraId, Math.max(0, (perCamera.get(file.cameraId) ?? 0) - file.bytes));
    }
  }


  /**
   * Emergência usada somente quando a fila durável recebeu ENOSPC.
   * Ordem de sacrifício:
   *   1) ring-buffer;
   *   2) evidência de vídeo não pinada;
   *   3) *.pinning, somente se ainda faltar a reserva mínima para fila/fotos.
   *
   * A fila/fotos de acontecimentos nunca fazem parte deste orçamento.
   */
  async releaseForEventPressure() {
    await this.prune(
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      false,
      false,
    );
    let after = await this.stats();
    if (after.filesystemFreeBytes >= after.reservedFreeBytes) return;

    await this.prune(
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      true,
      false,
    );
    after = await this.stats();
    if (after.filesystemFreeBytes >= after.reservedFreeBytes) return;

    // Último recurso: se nem ring nem evidência comum devolveram espaço
    // suficiente, a continuidade do recibo/fotos prevalece sobre vídeo.
    await this.prune(
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      true,
      true,
    );
  }

  async stats() {
    const files = await walkFiles(this.dataRoot);
    const limits = await this.limits();
    const timeline = files.filter((f) => f.kind === "timeline");
    const evidence = files.filter((f) => f.kind === "evidence");
    const persistentPinning = files.filter((f) => f.persistentPinning);
    const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
    const maxVideoBytes = this.effectiveBudget(limits, totalBytes, files, Date.now(), false);
    return {
      totalBytes,
      timelineBytes: timeline.reduce((sum, f) => sum + f.bytes, 0),
      evidenceBytes: evidence.reduce((sum, f) => sum + f.bytes, 0),
      persistentPinningBytes: persistentPinning.reduce((sum, f) => sum + f.bytes, 0),
      persistentPinningFiles: persistentPinning.length,
      receiptHeldEvidenceBytes: evidence.filter(f => f.receiptHeld).reduce((sum, f) => sum + f.bytes, 0),
      files: files.length,
      evidenceFiles: evidence.length,
      evidenceClips: evidence.filter((file) => file.path.toLowerCase().endsWith(".mp4")).length,
      cameras: new Set(files.map((f) => f.cameraId)).size,
      maxVideoBytes,
      configuredHardCapBytes: limits.hardCap,
      adaptiveCapBytes: limits.adaptiveCap,
      filesystemFreeBytes: limits.filesystemFree,
      reservedFreeBytes: limits.freeReserve,
      timelineEvictionsTotal: this.timelineEvictionsTotal,
      evidenceEvictionsTotal: this.evidenceEvictionsTotal,
      persistentPinningEvictionsTotal: this.persistentPinningEvictionsTotal,
    };
  }
}

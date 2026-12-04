import { MAX_TILES_PER_ORGANIZATION, pixelRect, validateMosaicWindows, type MosaicWindow } from "./layout.js";

type Pixels = { width: number; height: number; data: Buffer };
type Labels = (frame: Pixels, signal: AbortSignal) => Promise<{
  screenText?: string;
  tiles: Readonly<Record<string, string>>;
}>;

const CELLS = 8;
const MIN_TEXTURE = 7;
const MATCH_DISTANCE = 0.16;
const MIN_MARGIN = 0.11;
const TEMPORAL_DISTANCE = 0.10;
const ANCHOR_DISTANCE_LIMIT = 0.32;
const TEMPORAL_MAX_AGE_MS = 2_000;
const ADMIN_SCREEN = /\b(configura[cç](?:[aã]o|[oõ]es)|settings|playback|reprodu[cç][aã]o|login|sign in|administrator|administrador|exportar grava[cç][aã]o)\b/iu;

function label(value: string | undefined) {
  return value?.normalize("NFKC").toLocaleLowerCase("pt-BR").replace(/(?:\s*[·|]\s*)?(?:\b\d{1,2}:\d{2}(?::\d{2})?\b|\b\d+s\b)$/u, "")
    .trim().replace(/\s+/g, " ") || undefined;
}

function fingerprint(frame: Pixels, area: ReturnType<typeof pixelRect>) {
  const values: number[] = [];
  // Average multiple inner samples per cell so small motion and overlays near
  // the tile border do not dominate. Preserve spatial contrast across lighting.
  for (let row = 0; row < CELLS; row++) {
    for (let col = 0; col < CELLS; col++) {
      let sum = 0;
      for (const dy of [0.25, 0.5, 0.75]) {
        for (const dx of [0.25, 0.5, 0.75]) {
          const x = area.x + Math.floor(area.width * (0.1 + 0.8 * (col + dx) / CELLS));
          const y = area.y + Math.floor(area.height * (0.1 + 0.8 * (row + dy) / CELLS));
          const offset = (y * frame.width + x) * 4;
          sum += (29 * frame.data[offset]! + 150 * frame.data[offset + 1]! + 77 * frame.data[offset + 2]!) / 256;
        }
      }
      values.push(sum / 9);
    }
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const deviation = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
  if (mean < 12 || deviation < MIN_TEXTURE) return null;
  return values.map((value) => (value - mean) / deviation);
}

const regionSamples = Array.from({ length: 4 }, (_, excluded) =>
  Array.from({ length: CELLS * CELLS }, (_, index) => index).filter((index) =>
    (index >= CELLS * CELLS / 2 ? 2 : 0) + (index % CELLS >= CELLS / 2 ? 1 : 0) !== excluded));

function distance(a: number[], b: number[]) {
  return a.reduce((sum, n, i) => sum + (n - b[i]!) ** 2, 0) / a.length;
}

function regionDistance(a: number[], b: number[], samples: readonly number[]) {
  const size = samples.length;
  const meanA = samples.reduce((sum, i) => sum + a[i]!, 0) / size;
  const meanB = samples.reduce((sum, i) => sum + b[i]!, 0) / size;
  const spreadA = Math.sqrt(samples.reduce((sum, i) => sum + (a[i]! - meanA) ** 2, 0) / size);
  const spreadB = Math.sqrt(samples.reduce((sum, i) => sum + (b[i]! - meanB) ** 2, 0) / size);
  if (spreadA < 0.35 || spreadB < 0.35) return NaN;
  return samples.reduce((sum, i) => sum + ((a[i]! - meanA) / spreadA - (b[i]! - meanB) / spreadB) ** 2, 0) / size;
}

export type FixedTileContinuity = "consistent" | "unverified" | "uncertain";
type SuspensionReason = "geometry" | "administrative_screen" | "all_tiles_uncertain";
type TileReason = "label_conflict" | "competing_source" | "ambiguous_source" | "reference_distance" | "insufficient_texture";

/**
 * References come from the exact captured window that the customer confirmed.
 * User labels and visual continuity never leave this module as source IDs.
 */
export function openAuthorizedFixedMosaic(options: {
  layout: MosaicWindow;
  reference: Pixels;
  approval: { owner: true; pilot: true; fixedLayout: true };
  originalNames?: Readonly<Record<string, string>>;
  readLabels?: Labels;
  setupPreview?: true;
}) {
  const { reference, approval } = options;
  const layout = structuredClone(options.layout);
  validateMosaicWindows([layout], MAX_TILES_PER_ORGANIZATION, options.setupPreview ? MAX_TILES_PER_ORGANIZATION : undefined);
  if (approval?.owner !== true || approval.pilot !== true || approval.fixedLayout !== true) {
    throw new Error("mosaic_fixed_approval_required");
  }
  const geometryMatches = (frame: Pixels) => frame.width === layout.width && frame.height === layout.height &&
    frame.data.length === frame.width * frame.height * 4;
  if (!geometryMatches(reference)) throw new Error("mosaic_fixed_reference_mismatch");

  const tiles = layout.tiles.map(({ cameraId, rect }) => {
    const area = pixelRect(rect, layout.width, layout.height);
    return { cameraId, area, visual: fingerprint(reference, area), original: label(options.originalNames?.[cameraId]) };
  });
  const suspended = new Map<string, TileReason>();
  const unresolved = new Map<string, number>();
  let suspensionReason: SuspensionReason | undefined;
  let epoch = 0;
  const recent = new Map<string, { visual: number[]; at: number }>();
  const metrics = new Map<string, {
    anchorDistance: number | null; competitorDistance: number | null; temporalDistance: number | null;
    consecutiveUnverified: number; reason: TileReason | null;
  }>();
  const finite = (n: number) => Number.isFinite(n) ? n : null;

  return {
    interrupt() { epoch++; recent.clear(); },
    invalidateGeometry() { suspensionReason ??= "geometry"; },
    async assess(frame: Pixels, signal: AbortSignal): Promise<{
      content: "mosaic" | "menu" | "unavailable";
      tiles: Readonly<Record<string, FixedTileContinuity>>;
    }> {
      signal.throwIfAborted();
      if (!geometryMatches(frame)) suspensionReason ??= "geometry";
      if (suspensionReason) return { content: "unavailable" as const, tiles: {} };
      const observationEpoch = epoch;
      const labels = await options.readLabels?.(frame, signal);
      signal.throwIfAborted();
      if (observationEpoch !== epoch) return { content: "unavailable", tiles: {} };
      if (labels?.screenText && ADMIN_SCREEN.test(labels.screenText)) {
        suspensionReason = "administrative_screen";
        return { content: "menu" as const, tiles: {} };
      }
      const consistent: Record<string, FixedTileContinuity> = Object.create(null);
      const priorReferences = new Map(recent);
      for (const tile of tiles) {
        const id = tile.cameraId;
        if (suspended.has(id)) {
          consistent[id] = "uncertain";
          continue;
        }
        const observed = fingerprint(frame, tile.area);
        const competitors = tiles.flatMap((other) => other !== tile && other.visual ? [other.visual] : []);
        const own = observed && tile.visual ? distance(observed, tile.visual) : Infinity;
        const other = observed ? Math.min(...competitors.map((candidate) => distance(observed, candidate))) : Infinity;
        const seenName = label(labels?.tiles[id]);
        const now = performance.now();
        const prior = priorReferences.get(id);
        const temporal = observed && prior && now - prior.at <= TEMPORAL_MAX_AGE_MS ? distance(observed, prior.visual) : Infinity;
        const otherTemporal = observed ? Math.min(...[...priorReferences].flatMap(([key, candidate]) =>
          key !== id && now - candidate.at <= TEMPORAL_MAX_AGE_MS ? [distance(observed, candidate.visual)] : [])) : Infinity;

        let reason: TileReason | null = null;
        const anchored = own <= MATCH_DISTANCE && other - own >= MIN_MARGIN;
        if (tile.original && seenName && tile.original !== seenName) suspended.set(id, "label_conflict");
        else if (other <= MATCH_DISTANCE && other + MIN_MARGIN <= own) suspended.set(id, "competing_source");
        else if (otherTemporal <= TEMPORAL_DISTANCE && otherTemporal + MIN_MARGIN <= temporal && !anchored) {
          suspended.set(id, "competing_source");
        } else if (own <= MATCH_DISTANCE && !anchored || other <= MATCH_DISTANCE && !anchored) {
          reason = "ambiguous_source";
        } else if (anchored ||
          (own <= ANCHOR_DISTANCE_LIMIT && other - own >= MIN_MARGIN &&
            temporal <= TEMPORAL_DISTANCE && otherTemporal - temporal >= MIN_MARGIN) ||
          (observed && tile.visual && regionSamples.some((samples) => {
            const ownRegion = regionDistance(observed, tile.visual!, samples);
            return ownRegion <= MATCH_DISTANCE && competitors.every((candidate) =>
              regionDistance(observed, candidate, samples) - ownRegion >= MIN_MARGIN);
          }))) {
          // Only a strong immutable-anchor match can refresh the temporal
          // reference. Temporal and regional matches cannot train themselves.
          if (anchored && observed) recent.set(id, { visual: observed, at: now });
          unresolved.delete(id);
          consistent[id] = "consistent";
        } else {
          reason = !observed || !tile.visual ? "insufficient_texture" : "reference_distance";
        }
        reason = suspended.get(id) ?? reason;
        if (reason) {
          unresolved.set(id, Math.min(1_000_000, (unresolved.get(id) ?? 0) + 1));
          consistent[id] = suspended.has(id) ? "uncertain" : "unverified";
        }
        metrics.set(id, { anchorDistance: finite(own), competitorDistance: finite(other), temporalDistance: finite(temporal),
          consecutiveUnverified: unresolved.get(id) ?? 0, reason });
      }
      // Total uncertainty halts recording, but only proven conflicts latch
      // the whole group. Signal loss or insufficient detail may clear.
      if (suspended.size === tiles.length) suspensionReason = "all_tiles_uncertain";
      return { content: "mosaic" as const, tiles: consistent };
    },
    state: () => ({ tileMetrics: Object.fromEntries(metrics), reconfirm: !!suspensionReason, suspensionReason,
      suspended: [...suspended.keys()], tileSuspensionReasons: Object.fromEntries(suspended) }),
  };
}

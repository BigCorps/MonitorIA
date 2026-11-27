import { pixelRect, validateMosaicWindows, type MosaicWindow } from "./layout.js";

type Pixels = { width: number; height: number; data: Buffer };
type Labels = (frame: Pixels, signal: AbortSignal) => Promise<{
  screenText?: string;
  tiles: Readonly<Record<string, string>>;
}>;

const CELLS = 8;
const MIN_TEXTURE = 7;
const MATCH_DISTANCE = 0.16;
const MIN_MARGIN = 0.11;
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

function distance(a: number[], b: number[]) {
  return a.reduce((sum, n, i) => sum + (n - b[i]!) ** 2, 0) / a.length;
}

export type FixedTileContinuity = "consistent" | "uncertain";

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
}) {
  const { reference, approval } = options;
  const layout = structuredClone(options.layout);
  validateMosaicWindows([layout]);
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
  const suspended = new Set<string>();
  let reconfirm = false;

  return {
    async assess(frame: Pixels, signal: AbortSignal): Promise<{
      content: "mosaic" | "menu" | "unavailable";
      tiles: Readonly<Record<string, FixedTileContinuity>>;
    }> {
      signal.throwIfAborted();
      if (!geometryMatches(frame)) reconfirm = true;
      if (reconfirm) return { content: "unavailable" as const, tiles: {} };
      const labels = await options.readLabels?.(frame, signal);
      signal.throwIfAborted();
      if (labels?.screenText && ADMIN_SCREEN.test(labels.screenText)) {
        reconfirm = true;
        return { content: "menu" as const, tiles: {} };
      }
      const consistent: Record<string, FixedTileContinuity> = Object.create(null);
      for (const tile of tiles) {
        if (!suspended.has(tile.cameraId)) {
          const observed = fingerprint(frame, tile.area);
          const own = observed && tile.visual ? distance(observed, tile.visual) : Infinity;
          const nearestOther = observed ? Math.min(...tiles.map((other) =>
            other !== tile && other.visual ? distance(observed, other.visual) : Infinity)) : Infinity;
          const seenName = label(labels?.tiles[tile.cameraId]);
          const nameConflict = !!(tile.original && seenName && tile.original !== seenName);
          if (own > MATCH_DISTANCE || nearestOther - own < MIN_MARGIN || nameConflict) suspended.add(tile.cameraId);
        }
        consistent[tile.cameraId] = suspended.has(tile.cameraId) ? "uncertain" : "consistent";
      }
      // An entirely different page or modal should never auto-resume on return.
      if (suspended.size === tiles.length) reconfirm = true;
      return { content: "mosaic" as const, tiles: consistent };
    },
    state: () => ({ reconfirm, suspended: [...suspended] }),
  };
}

import { mkdir, writeFile, readFile, link, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { mosaicCropBounds, rectsOverlap, type MosaicRect } from "./layout.js";
import { cropMosaicEvidenceImage } from "./frame-crop.js";
import { openAuthorizedFixedMosaic } from "./fixed-mosaic.js";
import { minimumTileHeight, minimumTileWidth } from "./tile-detection.js";
import type { MapRejection, VipMosaicSetupMap } from "./setup-map-contract.js";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function validSetupMap(value: unknown): value is VipMosaicSetupMap {
  const map = value as VipMosaicSetupMap;
  return !!map && [map.groupId, map.revision, map.source, map.previewId].every((id) => typeof id === "string" && UUID.test(id)) &&
    Number.isInteger(map.width) && map.width > 0 && map.width <= 960 && Number.isInteger(map.height) && map.height > 0 && map.height <= 540 &&
    Array.isArray(map.tiles) && map.tiles.length > 0 && map.tiles.length <= 64 &&
    new Set(map.tiles.map((tile) => tile?.id)).size === map.tiles.length && map.tiles.every((tile, i) => {
      if (!tile || typeof tile.id !== "string" || !UUID.test(tile.id) || typeof tile.name !== "string" ||
          !tile.name.trim() || tile.name.length > 100 || typeof tile.context !== "string" || tile.context.length > 240 || !tile.rect) return false;
      const { left, right, top, bottom } = tile.rect;
      if (![left, right, top, bottom].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) ||
          left >= right || top >= bottom) return false;
      const bounds = mosaicCropBounds(tile.rect, map.width, map.height);
      return bounds.width >= minimumTileWidth && bounds.height >= minimumTileHeight &&
        map.tiles.slice(0, i).every((other) => !rectsOverlap(other.rect, tile.rect));
    });
}

type Frame = { data: Buffer; width: number; height: number; generation: number; epoch: number };

function sameRegion(a: MosaicRect, b: MosaicRect) {
  const overlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return overlap >= .5 * Math.min((a.right - a.left) * (a.bottom - a.top), (b.right - b.left) * (b.bottom - b.top));
}

export async function validateSetupMapSource(map: VipMosaicSetupMap, reference: Frame, current: Frame,
  previous: VipMosaicSetupMap | null, signal: AbortSignal): Promise<MapRejection | null> {
  if (current.generation !== reference.generation || current.epoch !== reference.epoch ||
      [reference, current].some((frame) => frame.width !== map.width || frame.height !== map.height)) return "source_changed";
  // Geometry revisions may refine an existing camera's area. Moving the same
  // identity onto a different channel requires a new tile.
  if (previous && map.tiles.some((tile) => {
    const old = previous.tiles.find(({ id }) => id === tile.id);
    return old && !sameRegion(old.rect, tile.rect);
  })) return "identity_uncertain";
  if (reference.data.equals(current.data)) return null;
  const layout = { windowId: map.groupId, groupId: map.groupId, revision: map.revision, width: map.width, height: map.height,
    tiles: map.tiles.map(({ id, rect }) => ({ cameraId: id, sourceId: id, rect })) };
  const verifier = openAuthorizedFixedMosaic({ layout, reference, setupPreview: true, approval: { owner: true, pilot: true, fixedLayout: true } });
  const continuity = await verifier.assess(current, signal);
  return continuity.content === "mosaic" && map.tiles.every(({ id }) => continuity.tiles[id] === "consistent")
    ? null : "identity_uncertain";
}

export async function storeSetupMap(root: string, map: VipMosaicSetupMap) {
  const directory = path.join(root, "setup-maps", map.groupId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const target = path.join(directory, map.revision + ".json");
  const temp = path.join(directory, randomUUID() + ".tmp");
  const content = JSON.stringify(map);
  try {
    await writeFile(temp, content, { mode: 0o600, flag: "wx", flush: true });
    await link(temp, target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (await readFile(target, "utf8") !== content) throw new Error("setup_map_revision_collision");
  } finally { await rm(temp, { force: true }); }
}

export function cropAppliedSetupTile(map: VipMosaicSetupMap, id: string, frame: Buffer) {
  const tile = map.tiles.find((item) => item.id === id);
  if (!tile) throw new Error("setup_map_tile_missing");
  return cropMosaicEvidenceImage(frame, tile.rect, map.width, map.height);
}

import { mkdir, writeFile, readFile, link, rm, open, readdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { mosaicCropBounds, pixelRect, rectsOverlap, type MosaicRect } from "./layout.js";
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
  return overlap >= .65 * Math.max((a.right - a.left) * (a.bottom - a.top), (b.right - b.left) * (b.bottom - b.top));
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

export async function retainedSetupSourcesMatch(previous: VipMosaicSetupMap, previousData: Buffer,
  candidate: VipMosaicSetupMap, current: Frame, signal: AbortSignal) {
  const retained = previous.tiles.filter(({ id }) => candidate.tiles.some((tile) => tile.id === id));
  if (!retained.length) return true;
  if (previous.width !== current.width || previous.height !== current.height) return false;
  const exact = retained.every(({rect})=>{
    const area=pixelRect(rect,previous.width,previous.height);
    for (let row=area.y;row<area.y+area.height;row++) {
      const offset=(row*previous.width+area.x)*4, end=offset+area.width*4;
      if (!previousData.subarray(offset,end).equals(current.data.subarray(offset,end))) return false;
    }
    return true;
  });
  if (exact) return true;
  const layout = { windowId: previous.groupId, groupId: previous.groupId, revision: previous.revision,
    width: previous.width, height: previous.height,
    tiles: previous.tiles.map(({id,rect})=>({cameraId:id,sourceId:id,rect})) };
  const fixed = openAuthorizedFixedMosaic({ layout, reference: { ...current, data: previousData },
    setupPreview: true, approval: { owner: true,pilot: true,fixedLayout: true } });
  const observed = await fixed.assess(current,signal);
  return observed.content === "mosaic" && retained.every(({id})=>observed.tiles[id]==="consistent");
}

/** Keep a local immutable reduced reference. It is never sent through the map API. */
export async function storeSetupReference(root: string, map: VipMosaicSetupMap, data: Buffer) {
  if (data.length !== map.width * map.height * 4) throw new Error("invalid_setup_reference");
  const masked = Buffer.alloc(data.length);
  for (const { rect } of map.tiles) {
    const area = pixelRect(rect,map.width,map.height);
    for (let y=area.y;y<area.y+area.height;y++) {
      const start=(y*map.width+area.x)*4;
      data.copy(masked,start,start,start+area.width*4);
    }
  }
  const directory = path.join(root, "setup-maps", map.groupId);
  const target = path.join(directory, map.revision + ".bgra");
  const temp = path.join(directory, randomUUID() + ".tmp");
  try {
    await writeFile(temp, masked, { mode: 0o600, flag: "wx", flush: true });
    await link(temp, target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await readSetupReference(root, map))?.equals(masked)) throw new Error("setup_reference_collision");
  } finally { await rm(temp, { force: true }); }
}

export async function readSetupReference(root: string, map: VipMosaicSetupMap) {
  if (!validSetupMap(map)) return null;
  const file = path.join(root, "setup-maps", map.groupId, map.revision + ".bgra");
  const handle = await open(file, "r").catch(() => null);
  if (!handle) return null;
  try {
    const expected = map.width * map.height * 4;
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== expected) return null;
    const data = Buffer.allocUnsafe(expected);
    let offset = 0;
    while (offset<expected) {
      const { bytesRead } = await handle.read(data,offset,expected-offset,offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    return data;
  } finally { await handle.close(); }
}


export async function pruneSetupReferences(root: string, groupId: string, keep: readonly string[]) {
  if (!UUID.test(groupId)) return;
  const directory=path.join(root,"setup-maps",groupId);
  for (const file of await readdir(directory).catch(()=>[])) {
    const revision = file.endsWith(".bgra") && file.slice(0,-5);
    if (revision && UUID.test(revision) && !keep.includes(revision)) await rm(path.join(directory,file),{force:true});
  }
}

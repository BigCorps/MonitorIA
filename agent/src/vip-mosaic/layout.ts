export const MAX_TILES_PER_WINDOW = 64;
export const MAX_TILES_PER_ORGANIZATION = 64;

export const mosaicPresets = {
  "1x1": [1, 1], "2x2": [2, 2], "2x3": [2, 3], "3x3": [3, 3], "3x4": [3, 4],
  "4x4": [4, 4], "4x6": [4, 6], "5x5": [5, 5], "4x8": [4, 8], "8x8": [8, 8],
} as const;

export type MosaicPreset = keyof typeof mosaicPresets;
export type MosaicRect = { left: number; top: number; right: number; bottom: number };
export type MosaicTile = { cameraId: string; sourceId: string; rect: MosaicRect };
export type MosaicWindow = {
  windowId: string;
  groupId: string;
  revision: string;
  width: number;
  height: number;
  tiles: MosaicTile[];
};

export function gridRects(rows: number, columns: number): MosaicRect[] {
  if (!Number.isInteger(rows) || !Number.isInteger(columns) || rows < 1 || columns < 1 || rows * columns > MAX_TILES_PER_WINDOW) {
    throw new Error("invalid_mosaic_grid");
  }
  return Array.from({ length: rows * columns }, (_, index) => {
    const x = index % columns;
    const y = Math.floor(index / columns);
    return { left: x / columns, right: (x + 1) / columns, top: y / rows, bottom: (y + 1) / rows };
  });
}

export function pixelRect(rect: MosaicRect, width: number, height: number) {
  const left = Math.ceil(rect.left * width - 1e-7);
  const top = Math.ceil(rect.top * height - 1e-7);
  return { x: left, y: top, width: Math.floor(rect.right * width + 1e-7) - left,
    height: Math.floor(rect.bottom * height + 1e-7) - top };
}

export function mosaicCropBounds(tile: MosaicRect, width: number, height: number) {
  const rect = pixelRect(tile, width, height);
  const x = Math.ceil(rect.x / 2) * 2;
  const y = Math.ceil(rect.y / 2) * 2;
  return { x, y, width: Math.floor((rect.x + rect.width - x) / 2) * 2,
    height: Math.floor((rect.y + rect.height - y) / 2) * 2 };
}

export function rectsOverlap(a: MosaicRect, b: MosaicRect) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function validateMosaicWindows(windows: readonly MosaicWindow[], limit = MAX_TILES_PER_ORGANIZATION,
  perWindow = MAX_TILES_PER_WINDOW) {
  const ids = new Set<string>();
  const windowIds = new Set<string>();
  const groupIds = new Set<string>();
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_TILES_PER_ORGANIZATION || !windows.length || windows.length > limit) {
    throw new Error("invalid_mosaic_limit");
  }

  for (const window of windows) {
    if (!window.windowId || !window.groupId || !window.revision || windowIds.has(window.windowId) || groupIds.has(window.groupId) ||
        !Number.isInteger(window.width) || !Number.isInteger(window.height) ||
        window.width < 1 || window.height < 1 || window.width * window.height > 16_777_216 ||
        !window.tiles.length || window.tiles.length > perWindow) throw new Error("invalid_mosaic_window");

    windowIds.add(window.windowId);
    groupIds.add(window.groupId);
    const approved: MosaicRect[] = [];
    const sources = new Set<string>();
    for (const { cameraId, sourceId, rect } of window.tiles) {
      const { left, top, right, bottom } = rect;
      if (!cameraId || !sourceId || ids.has(cameraId) || sources.has(sourceId) ||
          ![left, top, right, bottom].every((edge) => Number.isFinite(edge) && edge >= 0 && edge <= 1) ||
          left >= right || top >= bottom) throw new Error("invalid_mosaic_tile");
      const pixels = pixelRect(rect, window.width, window.height);
      if (pixels.width < 2 || pixels.height < 2 || approved.some((item) =>
        left < item.right && right > item.left && top < item.bottom && bottom > item.top)) {
        throw new Error("invalid_mosaic_region");
      }
      approved.push(rect);
      ids.add(cameraId);
      sources.add(sourceId);
    }
  }
  if (ids.size > limit) throw new Error("mosaic_camera_limit");
}

export type LumaFrame = { width: number; height: number; luma: Uint8Array };

/** Propose a preset only when continuous internal dividers corroborate it.
 * The returned rectangles still need user confirmation before any capture is accepted.
 */
export function suggestMosaicGrid(frame: LumaFrame): MosaicPreset | null {
  const { width, height, luma } = frame;
  if (width < 160 || height < 90 || luma.length !== width * height) return null;
  const dividers = (vertical: boolean, count: number) => {
    const major = vertical ? width : height;
    const minor = vertical ? height : width;
    const read = (line: number, offset: number) => vertical ? luma[offset * width + line]! : luma[line * width + offset]!;
    return Array.from({ length: count - 1 }, (_, index) => {
      const centre = Math.round((index + 1) * major / count);
      return [-2, -1, 0, 1, 2].some((delta) => {
        let votes = 0;
        for (let k = 1; k <= 32; k++) {
          const offset = Math.floor(k * minor / 33);
          const value = read(centre + delta, offset);
          if (value < 24 && read(centre - 8, offset) > value + 23 && read(centre + 8, offset) > value + 23) votes++;
        }
        // The 5×5 preset leaves one cell unused. Require corroboration
        // across most of the divider even with that inactive cell.
        return votes >= 23;
      });
    }).every(Boolean);
  };
  const matches = (Object.keys(mosaicPresets) as MosaicPreset[]).filter((preset) => {
    const [rows, columns] = mosaicPresets[preset];
    return rows * columns > 1 && dividers(true, columns) && dividers(false, rows);
  });
  // A 4×4 can contain the dividers of 2×2. Choose a strict refinement only.
  const refinements = matches.filter((candidate) => matches.every((other) =>
    mosaicPresets[candidate][0] % mosaicPresets[other][0] === 0 &&
    mosaicPresets[candidate][1] % mosaicPresets[other][1] === 0));
  return refinements.length === 1 ? refinements[0]! : null;
}

type Bounds = { left: number; top: number; right: number; bottom: number };
export const minimumTileWidth = 48;
export const minimumTileHeight = 32;

/** Dark, continuous dividers are evidence of geometry only. The result always needs review. */
export function suggestMosaicTiles(frame: LumaFrame): MosaicRect[] {
  const { width, height, luma } = frame;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 160 || height < 90 ||
      width * height > 16_777_216 || luma.length !== width * height) return [];

  function bestDivider(area: Bounds, vertical: boolean) {
    const start = vertical ? area.left : area.top;
    const end = vertical ? area.right : area.bottom;
    const low = vertical ? area.top : area.left;
    const high = vertical ? area.bottom : area.right;
    const min = vertical ? minimumTileWidth : minimumTileHeight;
    const read = (major: number, minor: number) => luma[vertical ? minor * width + major : major * width + minor]!;
    let best: { index: number; score: number } | undefined;
    for (let index = start + min; index <= end - min; index++) {
      let count = 0;
      for (let n = 1; n <= 32; n++) {
        const offset = low + Math.floor(n * (high - low) / 33);
        const center = read(index, offset);
        // A black or disconnected tile by itself must not create a divider.
        if (center <= 23 && read(index - 5, offset) >= center + 18 && read(index + 5, offset) >= center + 18) count++;
      }
      if (count < 24) continue;
      const score = count - Math.abs(index - (start + end) / 2) / (end - start);
      if (!best || score > best.score) best = { index, score };
    }
    return best;
  }

  const leaves: Bounds[] = [{ left: 0, top: 0, right: width, bottom: height }];
  let overflow = false;
  for (let i = 0; i < leaves.length;) {
    const area = leaves[i]!;
    const x = bestDivider(area, true);
    const y = bestDivider(area, false);
    if (!x && !y) { i++; continue; }
    if (leaves.length >= MAX_TILES_PER_WINDOW) { overflow = true; break; }
    if (x && (!y || x.score >= y.score)) {
      leaves.splice(i, 1, { ...area, right: x.index }, { ...area, left: x.index });
    } else if (y) {
      leaves.splice(i, 1, { ...area, bottom: y.index }, { ...area, top: y.index });
    }
  }

  const preset = suggestMosaicGrid(frame);
  if (preset) {
    const [rows, columns] = mosaicPresets[preset];
    const regular = gridRects(rows, columns).slice(0, MAX_TILES_PER_WINDOW);
    if (regular.length >= leaves.length) return regular;
  }
  if (overflow || leaves.length < 2) return [];
  return leaves.sort((a, b) => a.top - b.top || a.left - b.left).map(({ left, top, right, bottom }) =>
    ({ left: left / width, top: top / height, right: right / width, bottom: bottom / height }));
}

/** One dark still is insufficient to distinguish a disconnected camera from a dark scene. */
export function isDarkMosaicTile(frame: LumaFrame, tile: MosaicRect) {
  const area = pixelRect(tile, frame.width, frame.height);
  let light = 0;
  for (let y = 0; y < 8; y++) {
    const row = area.y + Math.floor((y + .5) * area.height / 8);
    for (let x = 0; x < 8; x++) {
      light += frame.luma[row * frame.width + area.x + Math.floor((x + .5) * area.width / 8)]!;
    }
  }
  return light / 64 < 14;
}

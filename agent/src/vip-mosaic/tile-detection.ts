import { MAX_TILES_PER_WINDOW, gridRects, mosaicPresets, pixelRect, suggestMosaicGrid, type LumaFrame, type MosaicRect } from "./layout.js";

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

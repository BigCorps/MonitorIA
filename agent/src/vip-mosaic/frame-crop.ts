import sharp from "sharp";
import { mosaicEvidenceCrop } from "./evidence.js";
import type { MosaicRect } from "./layout.js";

export function cropMosaicEvidenceImage(image: Buffer, rect: MosaicRect, width: number, height: number) {
  const crop = mosaicEvidenceCrop(rect, width, height);
  return sharp(image, { limitInputPixels: 3840 * 2160 }).extract({
    left: crop.x, top: crop.y, width: crop.width, height: crop.height,
  });
}

import { MOTION_HEIGHT, MOTION_WIDTH, buildMotionMask, calculateMotion, isLikelyCameraNoise } from "../motion.js";
import type { FixedTileContinuity } from "./fixed-mosaic.js";
import type { NormalizedPoint } from "../types.js";
import { pixelRect, validateMosaicWindows, type LumaFrame, type MosaicWindow } from "./layout.js";

export type MosaicCaptureFrame = LumaFrame & {
  windowId: string;
  revision: string;
  capturedAtMs: number;
  content: "mosaic" | "unverified" | "menu" | "unavailable";
  /** Current identity from a trusted source adapter, scoped to the window. */
  tileSources?: Readonly<Record<string, string>>;
  /** Local, explicitly approved fixed mosaic continuity. Never source IDs. */
  fixedContinuity?: Readonly<Record<string, FixedTileContinuity>>;
};

export type MosaicTileStatus = "available" | "black" | "stale" | "unverified" | "layout_changed";
export type MosaicTileSample = {
  cameraId: string;
  status: MosaicTileStatus;
  changedPercent: number;
  observedAtMs: number;
};

type TileState = { image: Uint8Array; changedAt: number };
const FRAME_MAX_AGE_MS = 5_000;

export class MosaicFrameMonitor {
  private readonly layout: MosaicWindow;
  private history = new Map<string, TileState>();
  private readonly masks: ReadonlyMap<string, Uint8Array>;
  private lastFrameAt = -1;
  private mustConfirm = false;
  private readonly tilesNeedingConfirmation = new Set<string>();

  constructor(layout: MosaicWindow, ignored: ReadonlyMap<string, NormalizedPoint[][]> = new Map(),
    private readonly freezeMs = 30_000,
    private readonly mode: "verified" | "fixed" = "verified") {
    validateMosaicWindows([layout]);
    if (!Number.isSafeInteger(freezeMs) || freezeMs <= 0) throw new Error("invalid_mosaic_freeze_timeout");
    this.layout = structuredClone(layout);
    this.masks = new Map([...ignored].map(([id, polygons]) => [id, buildMotionMask(polygons, "none")]));
  }

  resetCoverage() { this.history.clear(); }

  accept(frame: MosaicCaptureFrame, now = Date.now()): MosaicTileSample[] {
    const layout = this.layout;
    const unavailable = (status: MosaicTileStatus): MosaicTileSample[] =>
      layout.tiles.map(({ cameraId }) => ({ cameraId, status, changedPercent: 0, observedAtMs: now }));

    if (frame.windowId !== layout.windowId) return unavailable("unverified");
    if (this.mustConfirm || frame.revision !== layout.revision || frame.width !== layout.width || frame.height !== layout.height) {
      this.mustConfirm = true;
      this.history.clear();
      return unavailable("layout_changed");
    }
    if (!Number.isSafeInteger(frame.capturedAtMs) || !Number.isSafeInteger(now) ||
        frame.capturedAtMs <= this.lastFrameAt || frame.capturedAtMs > now || now - frame.capturedAtMs > FRAME_MAX_AGE_MS) {
      return unavailable("stale");
    }
    // A gap starts a new observation baseline. Do not turn accumulated
    // changes from an interval without coverage into current motion.
    if (frame.capturedAtMs - this.lastFrameAt > FRAME_MAX_AGE_MS) this.history.clear();
    this.lastFrameAt = frame.capturedAtMs;
    if (frame.content !== "mosaic" || frame.luma.length !== frame.width * frame.height) {
      this.history.clear();
      return unavailable("unverified");
    }

    return layout.tiles.map(({ cameraId, sourceId, rect }) => {
      const currentSource = frame.tileSources && Object.hasOwn(frame.tileSources, cameraId)
        ? frame.tileSources[cameraId] : undefined;
      const fixedStatus = frame.fixedContinuity && Object.hasOwn(frame.fixedContinuity, cameraId)
        ? frame.fixedContinuity[cameraId] : undefined;
      const available = this.mode === "verified" ? currentSource === sourceId : fixedStatus === "consistent";
      const conflict = this.mode === "verified" ? currentSource && currentSource !== sourceId : fixedStatus === "uncertain";
      if (conflict) this.tilesNeedingConfirmation.add(cameraId);
      if (!available || this.tilesNeedingConfirmation.has(cameraId)) {
        this.history.delete(cameraId);
        return { cameraId, status: this.tilesNeedingConfirmation.has(cameraId) ? "layout_changed" : "unverified",
          changedPercent: 0, observedAtMs: frame.capturedAtMs };
      }
      const area = pixelRect(rect, frame.width, frame.height);
      const mask = this.masks.get(cameraId);
      const image = new Uint8Array(MOTION_WIDTH * MOTION_HEIGHT);
      let visible = 0;
      let light = 0;
      for (let y = 0; y < MOTION_HEIGHT; y++) {
        const row = (area.y + Math.floor((y + 0.5) * area.height / MOTION_HEIGHT)) * frame.width;
        for (let x = 0; x < MOTION_WIDTH; x++) {
          const index = y * MOTION_WIDTH + x;
          const value = frame.luma[row + area.x + Math.floor((x + 0.5) * area.width / MOTION_WIDTH)]!;
          image[index] = value;
          if (!mask?.[index]) {
            visible++;
            light += value;
          }
        }
      }
      const observedAtMs = frame.capturedAtMs;
      if (!visible || light / visible < 8) {
        this.history.delete(cameraId);
        return { cameraId, status: visible ? "black" : "unverified", changedPercent: 0, observedAtMs };
      }

      const previous = this.history.get(cameraId);
      const motion = previous ? calculateMotion(previous.image, image, 20, mask) : null;
      const changed = !previous || image.some((value, index) => !mask?.[index] && value !== previous.image[index]);
      const changedAt = changed ? frame.capturedAtMs : previous!.changedAt;
      this.history.set(cameraId, { image, changedAt });
      // WGC publishes fresh, consented frames even for a genuinely still scene.
      // Without an independent source health signal, identical pixels in fixed mode
      // do not establish that an individual camera stopped updating.
      const frozen = this.mode !== "fixed" && frame.capturedAtMs - changedAt >= this.freezeMs;
      const changedPercent = motion && !frozen && !isLikelyCameraNoise(motion) ? motion.changedPixelPercent : 0;
      return { cameraId, status: frozen ? "stale" : "available", changedPercent, observedAtMs };
    });
  }
}

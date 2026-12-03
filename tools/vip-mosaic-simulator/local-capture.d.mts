import type { Readable } from "node:stream";

export type CaptureFrame = {
  width: number;
  height: number;
  data: Buffer;
  identity: { sequence: number; capturedAtMs: number } | null;
};

export function readMosaicEditorStream(
  source: Readable,
  setFrame: (frame: CaptureFrame | null) => void,
  onPacket?: () => void,
  onGap?: () => void,
): Promise<void>;

export function encodeMosaicBgraJpeg(frame: Pick<CaptureFrame, "width" | "height" | "data">): Promise<Buffer>;

export function createMosaicLocalCapture(
  executable: string,
  environment: NodeJS.ProcessEnv,
  launch?: typeof import("node:child_process").spawn,
): {
  state(): { selecting: boolean; gpu: "unknown" | "hardware" | "warp"; ready: boolean; generation: number; capturedAtMs: number | null };
  start(reply: { writeHead(status: number, headers?: Record<string,string>): { end(): unknown } }, showSelector?: boolean): Promise<void>;
  stop(): void;
  authorizedSnapshot(signal: AbortSignal): Promise<(CaptureFrame & { generation: number }) | null>;
  attach(generation: number, receiver: {
    offer(packet: import("../../agent/src/vip-mosaic/verified-capture.js").MosaicCapturePacket): void;
    interrupt?(): void;
    revoke(): unknown;
  }): boolean;
};

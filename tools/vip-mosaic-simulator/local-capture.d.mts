import type { Readable } from "node:stream";

export type CaptureFrame = {
  width: number;
  height: number;
  data: Buffer;
  identity: { sequence: number; capturedAtMs: number } | null;
};

export type AuthorizedCaptureSnapshot = CaptureFrame & {
  identity: NonNullable<CaptureFrame["identity"]>;
  generation: number;
  epoch: number;
  evidence?: AuthorizedCaptureSnapshot;
};

export function readMosaicEditorStream(
  source: Readable,
  setFrame: (frame: CaptureFrame | null) => void,
  onPacket?: () => void,
  onGap?: () => void,
): Promise<void>;

export function encodeMosaicBgraJpeg(frame: Pick<CaptureFrame, "width" | "height" | "data">): Promise<Buffer>;

export function encodeMosaicSetupJpeg(frame: Pick<CaptureFrame, "width" | "height" | "data">): Promise<Buffer>;

export function createMosaicLocalCapture(
  executable: string,
  environment: NodeJS.ProcessEnv,
  launch?: typeof import("node:child_process").spawn,
): {
  state(): { selecting: boolean; gpu: "unknown" | "hardware" | "warp"; ready: boolean; generation: number; epoch: number;
    width?: number|null; height?: number|null; evidenceWidth?: number|null; evidenceHeight?: number|null;
    capturedAtMs: number | null; received: number; sequence: number | null;
    lastInterruptionAtMs: number | null; interruption: import("../../agent/src/vip-mosaic/setup-contract.js").SetupReport["captureIssue"] };
  start(reply: { writeHead(status: number, headers?: Record<string,string>): { end(): unknown } }, showSelector?: boolean): Promise<void>;
  stop(): void;
  authorizedSnapshot(signal: AbortSignal, includeEvidence?: boolean): Promise<AuthorizedCaptureSnapshot | null>;
  confirmSnapshot(snapshot: AuthorizedCaptureSnapshot, signal: AbortSignal): Promise<boolean>;
  preview(reply: { writeHead(status: number, headers?: Record<string, string>): { end(data?: Buffer): unknown } }): Promise<void>;
  reference(generation: number, sequence: number): Promise<CaptureFrame | null>;
  detach(receiver: unknown): void;
  attach(generation: number, receiver: {
    offer(packet: import("../../agent/src/vip-mosaic/verified-capture.js").MosaicCapturePacket): void;
    interrupt?(): void;
    revoke(): unknown;
  }): boolean;
};

import { createHash } from "node:crypto";
import type { MosaicWindow } from "./layout.js";
import type { MosaicMonitoringWindow } from "./monitoring.js";

export type MosaicCapturePacket = {
  generation: number;
  sequence: number;
  capturedAtMs: number;
  width: number;
  height: number;
  data: Buffer;
};

type CaptureReference = Omit<MosaicCapturePacket, "data"> & {
  windowId: string;
  revision: string;
  sha256: string;
};
export type MosaicSourceReceipt = CaptureReference & {
  /* Supplied by a trusted adapter independently of the captured window. */
  content: "mosaic" | "menu" | "unavailable";
  tileSources: Readonly<Record<string, string>>;
};

type CaptureOptions = {
  layout: MosaicWindow;
  generation: number;
  monitor: Pick<MosaicMonitoringWindow, "accept" | "close">;
  identify: (reference: CaptureReference, signal: AbortSignal) => Promise<MosaicSourceReceipt | null>;
  encode: (packet: MosaicCapturePacket, signal: AbortSignal) => Promise<Buffer>;
  clock?: () => number;
};

function matches(receipt: MosaicSourceReceipt, reference: CaptureReference) {
  return receipt.generation === reference.generation && receipt.sequence === reference.sequence &&
    receipt.capturedAtMs === reference.capturedAtMs && receipt.width === reference.width &&
    receipt.height === reference.height && receipt.windowId === reference.windowId &&
    receipt.revision === reference.revision && receipt.sha256 === reference.sha256 &&
    ["mosaic", "menu", "unavailable"].includes(receipt.content);
}

async function bounded<T>(consent: AbortSignal, run: (signal: AbortSignal) => Promise<T>) {
  const signal = AbortSignal.any([consent, AbortSignal.timeout(1_500)]);
  signal.throwIfAborted();
  let cancel!: () => void;
  const deadline = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([run(signal), deadline]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

/**
 * No tracker ever infers source identity from OCR, position or process title.
 * A receipt must cover these exact pixels and the authorized capture generation.
 */
export function createVerifiedMosaicCapture(options: CaptureOptions) {
  const { generation, monitor } = options;
  const layout = structuredClone(options.layout);
  const clock = options.clock ?? Date.now;
  const consent = new AbortController();
  let pending: Promise<void> | undefined;
  let waiting: MosaicCapturePacket | undefined;
  let closing: Promise<void> | undefined;
  let sequence = 0;
  let dropped = 0;
  let failed = false;
  let lastSamples: Awaited<ReturnType<MosaicMonitoringWindow["accept"]>> = [];

  function revoke() {
    if (closing) return closing;
    consent.abort();
    waiting = undefined;
    lastSamples = [];
    // close() marks the monitor revoked synchronously before draining.
    const closed = monitor.close();
    closing = Promise.all([closed, pending]).then(() => undefined);
    void closing.catch(() => { failed = true; });
    return closing;
  }

  async function processPacket(packet: MosaicCapturePacket) {
    const { width, height, sequence, capturedAtMs, generation } = packet;
    const reference = {
      width, height, sequence, capturedAtMs, generation, windowId: layout.windowId,
      revision: layout.revision, sha256: createHash("sha256").update(packet.data).digest("hex"),
    };
    const fresh = () => capturedAtMs <= clock() && clock() - capturedAtMs <= 5_000;
    let content: "mosaic" | "unverified" | "menu" | "unavailable" = "unverified";
    let tileSources: Record<string, string> | undefined;
    let jpeg: Buffer = Buffer.alloc(0);
    if (width === layout.width && height === layout.height && fresh()) {
      const receipt = await bounded(consent.signal, (signal) => options.identify(reference, signal)).catch(() => null);
      consent.signal.throwIfAborted();
      if (receipt && matches(receipt, reference) && fresh()) {
        content = receipt.content;
        tileSources = Object.fromEntries(layout.tiles.flatMap(({ cameraId }) => {
          const source = Object.hasOwn(receipt.tileSources, cameraId) ? receipt.tileSources[cameraId] : undefined;
          return typeof source === "string" && source.length > 0 && source.length <= 256 ? [[cameraId, source]] : [];
        }));
        if (content === "mosaic" && Object.keys(tileSources).length) jpeg = await bounded(consent.signal, (signal) => options.encode(packet, signal));
      }
    }
    consent.signal.throwIfAborted();
    const samples = await monitor.accept({ width, height, capturedAtMs, windowId: layout.windowId, revision: layout.revision,
      content, jpeg, ...(tileSources ? { tileSources } : {}) }, clock());
    if (!consent.signal.aborted) lastSamples = samples;
  }

  return {
    revoke,
    offer(packet: MosaicCapturePacket) {
      if (consent.signal.aborted) return;
      if (packet.generation !== generation) {
        void revoke();
        return;
      }
      if (!Number.isSafeInteger(packet.sequence) || packet.sequence <= sequence ||
          !Number.isSafeInteger(packet.capturedAtMs) || packet.capturedAtMs <= 0 ||
          !Number.isInteger(packet.width) || packet.width < 1 || packet.width > 960 ||
          !Number.isInteger(packet.height) || packet.height < 1 || packet.height > 540 ||
          packet.data.length !== packet.width * packet.height * 4) {
        failed = true;
        void revoke();
        return;
      }
      sequence = packet.sequence;
      if (waiting) dropped++;
      waiting = { ...packet, data: Buffer.from(packet.data) };
      if (pending) return;
      pending = (async () => {
        while (waiting && !consent.signal.aborted) {
          const current = waiting;
          waiting = undefined;
          try {
            await processPacket(current);
          } catch {
            if (!consent.signal.aborted) {
              failed = true;
              void revoke();
            }
          }
        }
        pending = undefined;
      })();
    },
    async drain() {
      await pending;
      if (failed) throw new Error("mosaic_verified_capture_failed");
      const observed = lastSamples[0]?.observedAtMs;
      if (observed !== undefined && clock() - observed > 5_000) {
        return lastSamples.map((sample) => ({ ...sample, status: "stale" as const, changedPercent: 0 }));
      }
      return lastSamples;
    },
    state: () => ({ dropped, failed, revoked: consent.signal.aborted }),
  };
}

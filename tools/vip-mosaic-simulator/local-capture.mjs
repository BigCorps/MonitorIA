import { spawn } from "node:child_process";
import path from "node:path";
import sharp from "sharp";

const PREVIEW = 0x3150564d;
const HEARTBEAT = 0x3250564d;
const GAP = 0x3450564d;
const CAPTURE = 0x3350564d;
const EVIDENCE_CAPTURE = 0x3650564d;

export async function readMosaicEditorStream(source, setFrame, onPacket = () => {}, onGap = () => {}) {
  const iterator = source[Symbol.asyncIterator]();
  let remainder = Buffer.alloc(0);
  let lastSequence = 0;
  async function read(size) {
    const result = Buffer.allocUnsafe(size);
    for (let offset = 0; offset < size;) {
      if (!remainder.length) {
        const part = await iterator.next();
        if (part.done) {
          if (offset) throw new Error("incomplete_capture_packet");
          return null;
        }
        remainder = part.value;
      }
      const used = Math.min(size - offset, remainder.length);
      remainder.copy(result, offset, 0, used);
      offset += used;
      remainder = remainder.subarray(used);
    }
    return result;
  }

  try {
    for (;;) {
      const header = await read(12);
      if (!header) return;
      const magic = header.readUInt32LE(0);
      const width = header.readUInt32LE(4);
      const height = header.readUInt32LE(8);
      if (magic === HEARTBEAT && width === 0 && height === 0) {
        onPacket();
        continue;
      }
      if (magic === GAP && width === 0 && height === 0) { onPacket(); onGap(); continue; }
      const original = magic === EVIDENCE_CAPTURE;
      if ((magic !== PREVIEW && magic !== CAPTURE && !original) ||
          width > (original ? 3840 : 960) || height > (original ? 2160 : 540) ||
          (!!width !== !!height) || ((magic === CAPTURE || original) && !width)) {
        throw new Error("invalid_capture_packet");
      }
      if (!width) { onPacket(); setFrame(null); continue; }
      let identity = null;
      if (magic === CAPTURE || original) {
        const record = await read(12);
        if (!record) throw new Error("incomplete_capture_packet");
        const sequence = record.readUInt32LE(0);
        const capturedAtMs = Number(record.readBigUInt64LE(4));
        if (sequence <= lastSequence || !Number.isSafeInteger(capturedAtMs) || capturedAtMs <= 0) {
          throw new Error("invalid_capture_sequence");
        }
        lastSequence = sequence;
        identity = { sequence, capturedAtMs };
      }
      const data = await read(width * height * 4);
      if (!data) throw new Error("incomplete_capture_packet");
      onPacket();
      setFrame({ width, height, data, identity });
    }
  } finally {
    setFrame(null);
    await iterator.return?.();
  }
}

function mosaicRgb({ data, width, height }) {
  const rgb = Buffer.allocUnsafe(width * height * 3);
  for (let from = 0, to = 0; from < data.length; from += 4, to += 3) {
    rgb[to] = data[from + 2];
    rgb[to + 1] = data[from + 1];
    rgb[to + 2] = data[from];
  }
  return sharp(rgb, { raw: { width, height, channels: 3 } });
}

export async function encodeMosaicBgraJpeg(frame) {
  const rgb = mosaicRgb(frame);
  for (const quality of [86, 72, 55, 38]) {
    const output = await rgb.clone().jpeg({ quality }).toBuffer();
    if (output.length <= 2 * 1024 * 1024) return output;
  }
  throw new Error("mosaic_frame_over_budget");
}

export function mosaicPreviewSize(width, height) {
  const ratio = Math.min(1, 960 / width, 540 / height);
  return { width: Math.max(2, Math.floor(width * ratio) & ~1),
    height: Math.max(2, Math.floor(height * ratio) & ~1) };
}

export async function mosaicAnalysisFrame(frame) {
  const size = mosaicPreviewSize(frame.width, frame.height);
  if (size.width === frame.width && size.height === frame.height) return frame;
  const data = await mosaicRgb(frame).resize(size.width,size.height,{ fit: "fill" }).ensureAlpha().raw().toBuffer();
  for (let pos = 0; pos < data.length; pos += 4) {
    const red = data[pos];
    data[pos] = data[pos + 2];
    data[pos + 2] = red;
  }
  return { ...frame, ...size, data };
}


export async function encodeMosaicSetupJpeg(frame) {
  const image = mosaicRgb(frame);
  // Keep the native raster dimensions. The web editor and 4:2:0 crops
  // use this exact pixel grid even when the JPEG needs more compression.
  for (const quality of [86, 64, 42, 24]) {
    const jpeg = await image.clone().jpeg({ quality }).toBuffer();
    if (jpeg.length <= 256 * 1024 || quality === 24) return jpeg;
  }
  throw new Error("mosaic_preview_encoding_failed");
}

export function createMosaicLocalCapture(executable, environment, launch = spawn) {
  if (!path.isAbsolute(executable)) throw new Error("invalid_capture_executable");
  let capture;
  let frame;
  const shown = new Map();
  let receiver;
  let watchdog;
  const checkpoints = new Map();
  let requestId = 0;
  let controlReady = false;
  let gpu = "unknown";
  let consent = 0;
  let encoding = false;
  let lastPacketAt = 0;
  let lastFrameAt = 0;
  let selectorUntil = 0;
  let received = 0;
  let interruption = null;
  let nativeReason = null;
  let lastInterruptionAtMs = null;
  let fence = 0;
  const ready = () => Boolean(frame) && performance.now() - lastFrameAt < 4500;
  function interrupted(reason) {
    if (interruption !== reason) lastInterruptionAtMs = Date.now();
    interruption = reason;
  }

  function pause(reason = "capture_interrupted") {
    interrupted(nativeReason ?? reason);
    fence++;
    frame = undefined;
    shown.clear();
    receiver?.interrupt?.();
  }
  function revoke() {
    fence++;
    consent++;
    for (const checkpoint of checkpoints.values()) checkpoint.finish(false);
    frame = undefined;
    shown.clear();
    receiver?.revoke();
    receiver = undefined;
  }

  function stop(reason = "window_unavailable") {
    interrupted(reason);
    const child = capture;
    capture = undefined;
    controlReady = false;
    selectorUntil = 0;
    gpu = "unknown";
    revoke();
    child?.kill();
    clearInterval(watchdog);
  }

  function authorize(child, generation, sequence, signal) {
    if (capture !== child || !controlReady || consent !== generation || signal.aborted || checkpoints.size >= 4) return Promise.resolve(false);
    const request = Buffer.alloc(8);
    const id = ++requestId;
    request.writeUInt32LE(id, 0);
    request.writeUInt32LE(sequence, 4);
    return new Promise((resolve) => {
      const abort = () => finish(false);
      const finish = (allowed) => {
        if (!checkpoints.delete(id)) return;
        signal.removeEventListener("abort", abort);
        resolve(allowed && capture === child && consent === generation);
      };
      checkpoints.set(id, { sequence, finish });
      signal.addEventListener("abort", abort, { once: true });
      child.stdin.write(request, (error) => { if (error) finish(false); });
    });
  }

  return {
    stop,
    state: () => ({ gpu, selecting: !!capture && !ready() && performance.now() < selectorUntil, ready: ready(), generation: consent, epoch: fence, width: frame ? mosaicPreviewSize(frame.width,frame.height).width : null, height: frame ? mosaicPreviewSize(frame.width,frame.height).height : null,
      evidenceWidth: frame?.width ?? null, evidenceHeight: frame?.height ?? null, received, interruption, lastInterruptionAtMs, sequence: frame?.identity?.sequence ?? null, capturedAtMs: frame?.identity?.capturedAtMs ?? null }),
    attach(generation, approvedReceiver) {
      const stamp = frame?.identity?.capturedAtMs;
      if (!controlReady || !ready() || !stamp || stamp > Date.now() || Date.now() - stamp > 5_000 || generation !== consent || receiver) return false;
      receiver = approvedReceiver;
      return true;
    },
    detach(attached) {
      if (receiver === attached) receiver = undefined;
    },
    async authorizedSnapshot(signal, includeEvidence = false) {
      const snapshot = frame;
      const child = capture;
      const generation = consent;
      const stamp = snapshot?.identity?.capturedAtMs;
      const epoch = fence;
      if (!child || !stamp || !ready() || stamp > Date.now() || Date.now() - stamp > 5_000) return null;
      if (!await authorize(child, generation, snapshot.identity.sequence, signal) ||
          generation !== consent || epoch !== fence || !ready() || Date.now() - stamp > 5_000) return null;
      const authorized = { ...snapshot, generation, epoch };
      const reduced = await mosaicAnalysisFrame(authorized);
      if (generation !== consent || epoch !== fence || !ready() || signal.aborted || Date.now()-stamp>5_000) return null;
      return includeEvidence && reduced !== authorized ? { ...reduced, evidence: authorized } : reduced;
    },
    async confirmSnapshot(snapshot, signal) {
      const stamp = snapshot?.identity?.capturedAtMs;
      const fresh = () => !!stamp && stamp <= Date.now() && Date.now() - stamp <= 5_000 &&
        snapshot.generation === consent && snapshot.epoch === fence && ready();
      return fresh() && await authorize(capture, snapshot.generation, snapshot.identity.sequence, signal) && fresh();
    },
    async reference(generation, sequence) {
      const snapshot = shown.get(sequence);
      const child = capture;
      const epoch = fence;
      if (!ready() || !child || snapshot?.identity?.sequence !== sequence ||
          !await authorize(child, generation, sequence, AbortSignal.timeout(1_500)) || epoch !== fence || !ready()) return null;
      return mosaicAnalysisFrame(snapshot);
    },
    async start(reply, showSelector = false) {
      if (capture && showSelector && !ready() && performance.now() >= selectorUntil) stop();
      if (!capture) {
        capture = launch(executable, [], { env: { ...environment, MONITORIA_VIP_EDITOR_PIPE: "1" },
          shell: false, stdio: ["pipe", "pipe", "pipe"] });
        interruption = null;
        nativeReason = null;
        selectorUntil = performance.now() + 15_000;
        const process = capture;
        let position = 0;
        const reply = Buffer.alloc(8);
        process.stdin.on("error", () => { if (capture === process) stop(); });
        process.stderr.on("data", (chunk) => {
          if (capture !== process) return;
          for (const byte of chunk) {
            reply[position++] = byte;
            if (position !== reply.length) continue;
            position = 0;
            const id = reply.readUInt32LE(0);
            const sequence = reply.readUInt32LE(4);
            if (id === 0 && sequence === 0) {
              controlReady = true;
              revoke();
            } else if (id === 0 && (sequence === 1 || sequence === 2)) {
              gpu = sequence === 1 ? "hardware" : "warp";
            } else if (id === 0 && sequence >= 3 && sequence <= 7) {
              nativeReason = ["window_minimized","session_locked","window_closed","geometry_changed","capture_frame_gap"][sequence-3];
              interrupted(nativeReason);
            } else {
              const checkpoint = checkpoints.get(id);
              checkpoint?.finish(sequence === checkpoint.sequence);
            }
          }
        });
        process.stderr.once("end", () => { if (capture === process) stop(); });
        lastPacketAt = performance.now();
        watchdog = setInterval(() => {
          if (capture !== process) return;
          if (performance.now() - lastPacketAt > 30_000) stop("capture_timeout");
          else if (frame && !ready()) pause("capture_frame_gap");
        }, 1_000);
        watchdog.unref();
        process.once("close", () => {
          if (capture !== process) return;
          capture = undefined;
          interrupted("window_unavailable");
          controlReady = false;
          clearInterval(watchdog);
          revoke();
        });
        process.once("error", () => { if (capture === process) stop(); });
        void readMosaicEditorStream(process.stdout, (value) => {
          if (capture !== process) return;
          if (!value) {
            interrupted(nativeReason ?? "window_unavailable");
            revoke();
            return;
          }
          if (!value.identity && receiver) { pause(); return; }
          frame = value;
          if (value.identity) {
            received++;
            interruption = null;
            nativeReason = null;
            selectorUntil = 0;
          }
          lastFrameAt = performance.now();
          const generation = consent;
          if (value.identity) receiver?.offer({ ...value, ...value.identity, generation,
            authorize: (sequence, signal) => authorize(process, generation, sequence, signal),
            canResume: () => capture === process && generation === consent && controlReady });
        }, () => { if (capture === process) lastPacketAt = performance.now(); }, () => { if (capture === process) pause(); }).catch(() => { if (capture === process) stop("capture_protocol"); });
        const started = await new Promise((resolve) => {
          process.once("spawn", () => resolve(true));
          process.once("error", () => resolve(false));
        });
        if (!started) { reply.writeHead(503).end(); return; }
      }
      reply.writeHead(202, { "Cache-Control": "no-store" }).end();
    },
    async preview(reply) {
      if (!ready()) { reply.writeHead(204, { "Cache-Control": "no-store" }).end(); return; }
      if (encoding) { reply.writeHead(429).end(); return; }
      encoding = true;
      const generation = consent;
      try {
        const snapshot = frame;
        const jpeg = await encodeMosaicBgraJpeg(await mosaicAnalysisFrame(snapshot));
        const nativeConfirmed = !controlReady || !snapshot.identity ||
          await authorize(capture, generation, snapshot.identity.sequence, AbortSignal.timeout(1_500));
        if (!nativeConfirmed || !ready() || generation !== consent) {
          reply.writeHead(204, { "Cache-Control": "no-store" }).end(); return;
        }
        const age = Date.now() - (snapshot.identity?.capturedAtMs ?? 0);
        const current = snapshot.identity && age >= 0 && age <= 5_000 ? snapshot.identity.sequence : null;
        if (current !== null) {
          shown.set(current, snapshot);
          if (shown.size > 2) shown.delete(shown.keys().next().value);
        }
        reply.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
          "X-MonitorIA-Capture-Generation": String(generation),
          ...(current !== null ? { "X-MonitorIA-Capture-Sequence": String(current) } : {}) }).end(jpeg);
      } catch {
        if (!reply.destroyed) reply.writeHead(503).end();
      } finally {
        encoding = false;
      }
    },
  };
}

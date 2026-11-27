import { spawn } from "node:child_process";
import path from "node:path";
import sharp from "sharp";

const PREVIEW = 0x3150564d;
const HEARTBEAT = 0x3250564d;
const CAPTURE = 0x3350564d;

export async function readMosaicEditorStream(source, setFrame, onPacket = () => {}) {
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
      if ((magic !== PREVIEW && magic !== CAPTURE) || width > 960 || height > 540 ||
          (!!width !== !!height) || (magic === CAPTURE && !width)) {
        throw new Error("invalid_capture_packet");
      }
      if (!width) { onPacket(); setFrame(null); continue; }
      let identity = null;
      if (magic === CAPTURE) {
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

export function encodeMosaicBgraJpeg({ data, width, height }) {
  const rgb = Buffer.allocUnsafe(width * height * 3);
  for (let from = 0, to = 0; from < data.length; from += 4, to += 3) {
    rgb[to] = data[from + 2];
    rgb[to + 1] = data[from + 1];
    rgb[to + 2] = data[from];
  }
  return sharp(rgb, { raw: { width, height, channels: 3 } }).jpeg({ quality: 86 }).toBuffer();
}

export function createMosaicLocalCapture(executable, environment, launch = spawn) {
  if (!path.isAbsolute(executable)) throw new Error("invalid_capture_executable");
  let capture;
  let frame;
  let receiver;
  let watchdog;
  let consent = 0;
  let encoding = false;
  let lastPacketAt = 0;
  const ready = () => Boolean(frame) && performance.now() - lastPacketAt < 4500;
  function revoke() {
    consent++;
    frame = undefined;
    receiver?.revoke();
    receiver = undefined;
  }

  function stop() {
    revoke();
    capture?.kill();
    clearInterval(watchdog);
  }

  return {
    stop,
    state: () => ({ ready: ready(), generation: consent, capturedAtMs: frame?.identity?.capturedAtMs ?? null }),
    attach(generation, approvedReceiver) {
      const stamp = frame?.identity?.capturedAtMs;
      if (!ready() || !stamp || stamp > Date.now() || Date.now() - stamp > 5_000 || generation !== consent || receiver) return false;
      receiver = approvedReceiver;
      return true;
    },
    async start(reply) {
      if (!capture) {
        capture = launch(executable, [], { env: { ...environment, MONITORIA_VIP_EDITOR_PIPE: "1" },
          shell: false, stdio: ["ignore", "pipe", "ignore"] });
        const process = capture;
        watchdog = setInterval(() => {
          if (capture === process && frame && !ready()) revoke();
        }, 1_000);
        watchdog.unref();
        process.once("close", () => {
          if (capture !== process) return;
          capture = undefined;
          clearInterval(watchdog);
          revoke();
        });
        process.once("error", () => { if (capture === process) revoke(); });
        void readMosaicEditorStream(process.stdout, (value) => {
          if (capture !== process) return;
          if (!value) {
            revoke();
            return;
          }
          if (!value.identity && receiver) revoke();
          frame = value;
          if (value.identity) receiver?.offer({ ...value, ...value.identity, generation: consent });
        }, () => { if (capture === process) lastPacketAt = performance.now(); }).catch(() => { if (capture === process) stop(); });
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
        const jpeg = await encodeMosaicBgraJpeg(frame);
        if (!ready() || generation !== consent) { reply.writeHead(204, { "Cache-Control": "no-store" }).end(); return; }
        reply.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
          "X-MonitorIA-Capture-Generation": String(generation) }).end(jpeg);
      } catch {
        if (!reply.destroyed) reply.writeHead(503).end();
      } finally {
        encoding = false;
      }
    },
  };
}

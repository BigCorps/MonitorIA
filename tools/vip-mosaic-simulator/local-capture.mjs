import { spawn } from "node:child_process";
import path from "node:path";
import sharp from "sharp";

const MAGIC = 0x3150564d;

export async function readMosaicEditorStream(source, setFrame, onPacket = () => {}) {
  const iterator = source[Symbol.asyncIterator]();
  let remainder = Buffer.alloc(0);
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
      if (magic === 0x3250564d && width === 0 && height === 0) {
        onPacket();
        continue;
      }
      if (magic !== MAGIC || width > 960 || height > 540 || (!!width !== !!height)) {
        throw new Error("invalid_capture_packet");
      }
      if (!width) { onPacket(); setFrame(null); continue; }
      const data = await read(width * height * 4);
      if (!data) throw new Error("incomplete_capture_packet");
      onPacket();
      setFrame({ width, height, data });
    }
  } finally {
    setFrame(null);
    await iterator.return?.();
  }
}

export function createMosaicLocalCapture(executable, environment) {
  if (!path.isAbsolute(executable)) throw new Error("invalid_capture_executable");
  let capture;
  let frame;
  let consent = 0;
  let encoding = false;
  let lastPacketAt = 0;
  const ready = () => Boolean(frame) && performance.now() - lastPacketAt < 4500;
  function stop() {
    consent++;
    frame = undefined;
    capture?.kill();
  }

  return {
    stop,
    state: () => ({ ready: ready(), generation: consent }),
    async start(reply) {
      if (!capture) {
        capture = spawn(executable, [], { env: { ...environment, MONITORIA_VIP_EDITOR_PIPE: "1" },
          shell: false, stdio: ["ignore", "pipe", "ignore"] });
        const process = capture;
        process.once("close", () => {
          if (capture !== process) return;
          capture = undefined;
          frame = undefined;
          consent++;
        });
        process.once("error", () => { if (capture === process) { frame = undefined; consent++; } });
        void readMosaicEditorStream(process.stdout, (value) => {
          if (capture !== process) return;
          frame = value ?? undefined;
          if (!value) consent++;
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
        const { data, width, height } = frame;
        const rgb = Buffer.allocUnsafe(width * height * 3);
        for (let from = 0, to = 0; from < data.length; from += 4, to += 3) {
          rgb[to] = data[from + 2];
          rgb[to + 1] = data[from + 1];
          rgb[to + 2] = data[from];
        }
        const jpeg = await sharp(rgb, { raw: { width, height, channels: 3 } }).jpeg({ quality: 86 }).toBuffer();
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

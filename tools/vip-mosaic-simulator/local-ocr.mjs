import { spawn } from "node:child_process";
import sharp from "sharp";

const MAX_INPUT = 512 * 1024;
const MAX_PIXELS = 1024 * 512;
const MAX_OUTPUT = 8192;

export function createLocalOcr({ executable, language = "eng", env }) {
  if (!/^[a-z]{3}(?:\+[a-z]{3})?$/.test(language)) throw new Error("invalid_ocr_language");
  let busy = false;
  return async function readNames(request, reply) {
    if (busy) { reply.writeHead(429).end(); return; }
    if (request.headers["content-type"] !== "image/png") { reply.writeHead(415).end(); return; }

    busy = true;
    const signal = AbortSignal.timeout(5000);
    const cancel = () => request.destroy();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_INPUT) { reply.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const image = sharp(Buffer.concat(chunks), { limitInputPixels: MAX_PIXELS, failOn: "warning" });
      const { format, width, height, pages } = await image.metadata();
      if (format !== "png" || pages > 1 || !width || !height || width > 1024 || height > 512) {
        reply.writeHead(400).end(); return;
      }
      // Decode and re-encode a small grayscale strip. No unvalidated browser
      // bytes are passed to the recognizer and no image is written to disk.
      const png = await image.grayscale().png().toBuffer();
      signal.throwIfAborted();
      const stdout = await new Promise((resolve, reject) => {
        const process = spawn(executable, ["stdin", "stdout", "-l", language, "--psm", "6"], {
          env, signal, shell: false, stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
        });
        const chunks = [];
        let length = 0;
        process.stdout.on("data", (chunk) => {
          length += chunk.length;
          if (length > MAX_OUTPUT) process.kill();
          else chunks.push(chunk);
        });
        process.stdin.on("error", () => {});
        process.on("error", reject);
        process.on("close", (code) => {
          if (code !== 0 || length > MAX_OUTPUT) reject(new Error("local_ocr_failed"));
          else resolve(Buffer.concat(chunks).toString("utf8"));
        });
        process.stdin.end(png);
      });
      const lines = stdout.split(/\r?\n/).map((line) => line.trim().slice(0, 120)).filter(Boolean).slice(0, 12);
      reply.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(lines));
    } catch {
      if (!reply.destroyed) reply.writeHead(503).end();
    } finally {
      signal.removeEventListener("abort", cancel);
      busy = false;
    }
  };
}

/** Sample text from the captured mosaic in memory, never from a browser request. */
export function createMosaicScreenLabels({ executable, language = "por+eng", env, tiles }) {
  if (!/^[a-z]{3}(?:\+[a-z]{3})?$/.test(language)) throw new Error("invalid_ocr_language");
  const empty = { screenText: "", tiles: {} };
  let completed;
  let running = false;
  let next = 0;

  async function scan({ data, width, height }, signal) {
    const jpeg = await sharp(data, { raw: { width, height, channels: 4 } })
      .removeAlpha().grayscale().png().toBuffer();
    signal.throwIfAborted();
    const report = await new Promise((resolve, reject) => {
      const child = spawn(executable, ["stdin", "stdout", "-l", language, "--psm", "11", "tsv"], {
        env, signal, shell: false, stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
      });
      const chunks = [];
      let size = 0;
      child.stdout.on("data", (chunk) => {
        if ((size += chunk.length) > 32_768) child.kill();
        else chunks.push(chunk);
      });
      child.stdin.on("error", () => {});
      child.on("error", reject);
      child.on("close", (code) => code === 0 && size <= 32_768
        ? resolve(Buffer.concat(chunks).toString("utf8")) : reject(new Error("local_ocr_failed")));
      child.stdin.end(jpeg);
    }).catch(() => null);
    // OCR is additional context. If its process exceeds the caller deadline,
    // honor cancellation and discard the sample.
    signal.throwIfAborted();
    if (!report) return empty;
    const words = report.split(/\r?\n/).slice(1).flatMap((line) => {
      const fields = line.split("\t");
      const [left, top, w, h, confidence] = fields.slice(6, 11).map(Number);
      const value = fields[11]?.trim();
      return fields[0] === "5" && confidence >= 70 && value
        ? [{ x: (left + w / 2) / width, y: (top + h / 2) / height, value: value.slice(0, 120) }] : [];
    });
    return {
      screenText: words.map(({ value }) => value).join(" "),
      tiles: Object.fromEntries(tiles.flatMap(({ cameraId, rect, originalName }) => {
        if (!originalName) return [];
        const label = words.filter(({ x, y }) => x >= rect.left && x <= rect.right &&
          y >= rect.top && y <= rect.top + (rect.bottom - rect.top) * 0.16).map(({ value }) => value).join(" ");
        return label && label.length <= 120 ? [[cameraId, label]] : [];
      })),
    };
  }

  return async (frame, consent) => {
    consent.throwIfAborted();
    const now = performance.now();
    const result = completed?.validUntil > now ? completed.labels : empty;
    completed = undefined;
    if (!running && now >= next) {
      running = true;
      next = now + 10_000;
      // Optional OCR only vetoes an otherwise visual match. Keep its
      // lifetime bounded and do not stall the 500 ms capture cadence.
      const signal = AbortSignal.any([consent, AbortSignal.timeout(1_500)]);
      void scan(frame, signal).then((labels) => {
        if (!signal.aborted) completed = { labels, validUntil: now + 2_000 };
      }).catch(() => undefined).finally(() => { running = false; });
    }
    return result;
  };
}

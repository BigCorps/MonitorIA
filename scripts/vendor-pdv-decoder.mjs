// Server-only, pinned decoder. Never download or execute software at request time.
import { mkdir, mkdtemp, readFile, writeFile, rename, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const expectedArchive = "bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa";
const expectedExecutable = "e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99";
const maxArchiveBytes = 40 * 1024 * 1024;

if (process.platform !== "linux" || process.arch !== "x64") {
  if (process.env.VERCEL === "1") throw Error("Unsupported PDV server decoder architecture");
  console.log("[pdv-decoder] local non-Linux-x64; not provisioning server decoder");
  process.exit(0);
}

async function downloadArchive() {
  const response = await fetch("https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-linux-x64.gz", {
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok || !response.body) throw Error("PDV decoder download failed");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxArchiveBytes) {
      await reader.cancel();
      throw Error("PDV decoder size");
    }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks);
  if (hash(bytes) !== expectedArchive) throw Error("PDV decoder SHA-256 mismatch");
  return bytes;
}

const cache = process.env.VERCEL === "1"
  ? resolve(".next/cache/monitoria-web/decoder", [
    process.platform, process.arch, process.versions.node, hash(await readFile("package-lock.json")), expectedArchive,
  ].join("-"))
  : resolve(".cache/monitoria-web/decoder");
const runtime = resolve("runtime-assets/pdv");
const cachedArchive = resolve(cache, "ffmpeg.gz");
const runtimeArchive = resolve(runtime, "ffmpeg.gz");

await mkdir(cache, { recursive: true });
await mkdir(runtime, { recursive: true });
const cacheScratch = await mkdtemp(resolve(cache, ".prepare-"));
const runtimeScratch = await mkdtemp(resolve(runtime, ".prepare-"));
try {
  const cacheFile = await stat(cachedArchive).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const cached = cacheFile?.isFile() && cacheFile.size <= maxArchiveBytes ? await readFile(cachedArchive) : null;
  const hit = cached !== null && hash(cached) === expectedArchive;
  console.log(`[pdv-decoder] verified archive cache: ${hit ? "hit" : cacheFile ? "invalid" : "cold"}`);
  const archive = hit ? cached : await downloadArchive();
  const raw = gunzipSync(archive, { maxOutputLength: 85 * 1024 * 1024 });
  if (hash(raw) !== expectedExecutable) throw Error("PDV decoder executable SHA-256 mismatch");

  // Verify by round-tripping a synthetic MP4 before publishing an archive.
  const executable = resolve(cacheScratch, "ffmpeg-check");
  const input = resolve(cacheScratch, "smoke.mp4");
  const frame = resolve(cacheScratch, "smoke.jpg");
  await writeFile(executable, raw, { mode: 0o700 });
  execFileSync(executable, ["-nostdin", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
    "color=c=blue:s=320x240:r=12:d=3", "-c:v", "libx264", "-threads", "1", input],
  { timeout: 15_000, stdio: "pipe" });
  execFileSync(executable, ["-nostdin", "-loglevel", "error", "-y", "-protocol_whitelist",
    "file,pipe", "-f", "mov", "-i", input, "-frames:v", "1", frame],
  { timeout: 15_000, stdio: "pipe" });
  const jpg = await readFile(frame);
  if (jpg[0] !== 255 || jpg[1] !== 216 || jpg.length < 512) throw Error("PDV decoder smoke");

  if (!hit) {
    const verified = resolve(cacheScratch, "ffmpeg.gz");
    await writeFile(verified, archive);
    await rename(verified, cachedArchive);
  }
  const prepared = resolve(runtimeScratch, "ffmpeg.gz");
  await writeFile(prepared, archive);
  await rename(prepared, runtimeArchive);
} finally {
  await Promise.all([cacheScratch, runtimeScratch].map(path => rm(path, { recursive: true, force: true })));
}
console.log("[pdv-decoder] pinned SHA-256 and synthetic MP4 decoding passed");

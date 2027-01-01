// Volatile look-back for the existing early event pin worker. No files are
// released by this module. A cache hit is neither a receipt nor a clip.
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { link, lstat, open, realpath, statfs, unlink } from "node:fs/promises";
import path from "node:path";
import { pinnedEventEnabled } from "./pinned-copy.js";
import { v104RtspContinuityEnabled } from "../v104/rtsp-continuity.js";

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const TS = /^(\d{13})-(\d{6})\.ts$/;
const TTL = 90_000;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_ITEM = 2 * 1024 * 1024;
type Source = {path:string; bytes:number; mtimeMs:number; cameraId:string};
type Entry = Source & { data:Buffer; until:number };
const recent = new Map<string, Entry>();
let timer: ReturnType<typeof setTimeout> | undefined;
let busy = false;

function enabled(root:string, camera:string) {
  if (!pinnedEventEnabled(camera) || !v104RtspContinuityEnabled() ||
      process.env.MONITORIA_CLOUD_LIVE_HEADROOM !== "1" ||
      !path.isAbsolute(root) || process.env.MONITORIA_CONFIG_DIR !== root) return false;
  const installation = path.basename(path.dirname(root));
  return ID.test(installation) && path.basename(root) === "state" &&
    process.env.MONITORIA_CLOUD_EVENT_PREROLL === installation + ":" + camera;
}

// A late first frame is an observation, not a new event boundary.
// Reuse the same installation opt-in and the existing look-back horizon.
export function canRevisitEventStart(root:string, camera:string, delayMs:number):boolean {
  return delayMs > 0 && delayMs <= TTL && enabled(root,camera);
}

function expire() {
  const now = Date.now();
  let next = Infinity;
  for (const [key,item] of recent) {
    if (now >= item.until || item.mtimeMs > now) recent.delete(key);
    else next = Math.min(next,item.until);
  }
  if (timer) clearTimeout(timer);
  timer = undefined;
  if (recent.size) {
    timer = setTimeout(expire,Math.max(1,Math.ceil(next-now)));
    timer.unref();
  }
}

function makeRoom(bytes:number) {
  expire();
  let total = bytes;
  for (const item of recent.values()) total += item.bytes;
  for (const [key,item] of recent) {
    if (total <= MAX_BYTES && recent.size < 128) break;
    total -= item.bytes;
    recent.delete(key);
  }
}

// Called only for normal pressure eviction. The caller still checks for
// newly claimed sources just before unlink. Never delay an ENOSPC pass.
export async function deferOrRemember(root:string,file:Source):Promise<boolean> {
  if (!enabled(root,file.cameraId)) return false;
  const directory = path.join(root,"clip-buffer",file.cameraId);
  const m = TS.exec(path.basename(file.path));
  const now = Date.now();
  // A second eviction may be a rewritten source, even at the same path.
  recent.delete(file.path);
  if (!m || path.dirname(file.path) !== directory || file.mtimeMs <= now-TTL ||
      file.mtimeMs > now || Number(m[1]) > file.mtimeMs) return false;
  const next = m[1]+"-"+String(Number(m[2])+1).padStart(6,"0")+".ts";
  // A file can still be growing when the prune scan sees it. Do not unlink
  // the muxer's current output or let the skip evict additional evidence.
  try {
    const later = await lstat(path.join(directory,next));
    if (!later.isFile() || later.nlink!==1 || later.mtimeMs<file.mtimeMs) return true;
  } catch { return true; }
  if (busy) return true;
  busy = true;
  try {
    if (await realpath(directory) !== directory) return false;
    const handle = await open(file.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.nlink !== 1 || before.size !== file.bytes ||
          before.mtimeMs !== file.mtimeMs) return true;
      // A scan can see an empty or partially flushed segment, then its
      // successor appears while we walk the evidence tree. Only classify
      // size after fstat confirms that the scan is still current. A changed
      // file stays on disk for the next pin or prune pass.
      if (before.size < 752 || before.size > MAX_ITEM || before.size % 188) return false;
      makeRoom(file.bytes);
      const data = Buffer.alloc(file.bytes);
      const {bytesRead} = await handle.read(data,0,data.length,0);
      const after = await handle.stat();
      const current = await lstat(file.path);
      if (bytesRead !== data.length || after.ctimeMs !== before.ctimeMs ||
          after.size !== before.size || current.dev !== before.dev || current.ino !== before.ino ||
          current.ctimeMs !== before.ctimeMs || current.nlink !== 1) return true;
      for (let i=0;i<data.length;i+=188) if (data[i] !== 0x47) return false;
      recent.set(file.path,{...file,data,until:file.mtimeMs+TTL});
      expire();
    } finally { await handle.close(); }
  } catch { return true; }
  finally { busy = false; }
  return false;
}

// Only candidates from the live muxer generation can re-enter the normal pin
// selection. The pin worker still applies its own before/after time limits.
export function rememberedSegments(directory:string,names:string[]) {
  const camera = path.basename(directory);
  const root = path.dirname(path.dirname(directory));
  if (!recent.size || !enabled(root,camera) || path.join(root,"clip-buffer",camera)!==directory) return [];
  expire();
  const live = new Set(names);
  const latest = names.filter(n=>TS.test(n)).sort().at(-1);
  if (!latest) return [];
  const candidates = [];
  for (const item of recent.values()) {
    const name = path.basename(item.path);
    if (path.dirname(item.path)!==directory || item.cameraId!==camera || live.has(name) ||
        latest.slice(0,13)!==name.slice(0,13) || latest<=name) continue;
    // Use the same provisional 3 s window as the on-disk timeline. Rebuild
    // from consecutive closes and probe ambiguous boundaries before assembly.
    candidates.push({name,path:item.path,bytes:item.bytes,modifiedAt:item.mtimeMs,
      startedAt:item.mtimeMs-3000,remembered:true as const});
  }
  return candidates;
}

// The destination is the ordinary event's private pin, created exclusively.
// No writes to the source tree, old receipts, period pairs or fiscal records.
export async function pinRemembered(file:{path:string;bytes:number;modifiedAt:number},dest:string) {
  const item = recent.get(file.path);
  if (!item) throw new Error("event_preroll_expired");
  const root = path.dirname(path.dirname(path.dirname(file.path)));
  const parent = path.dirname(dest);
  const fs = await statfs(parent);
  const available = Number(fs.bavail)*Number(fs.bsize);
  if (!enabled(root,item.cameraId) || path.dirname(parent)!==path.join(root,"event-video-evidence",item.cameraId) ||
      !Number.isSafeInteger(available) || available < (2048 + 64) * 1024**2 + item.bytes ||
      !/^[a-zA-Z0-9-]+\.pinning$/.test(path.basename(parent)) ||
      path.basename(dest)!==path.basename(file.path) || file.bytes!==item.bytes ||
      item.mtimeMs!==file.modifiedAt || await realpath(parent)!==parent ||
      Date.now()<item.mtimeMs || Date.now()>=item.until ||
      recent.get(file.path)!==item) throw new Error("event_preroll_unavailable");
  // A short write must not leave a partial TS at the final name. Publish
  // only after close, without replacing a concurrent successful pin.
  const staging = path.join(parent, ".preroll-"+randomUUID()+".tmp");
  const out = await open(staging,"wx",0o600);
  try {
    try {
      await out.writeFile(item.data);
      if ((await out.stat()).size !== item.bytes) throw new Error("event_preroll_short_write");
    } finally { await out.close(); }
    if (Date.now() >= item.until || recent.get(file.path)!==item || !enabled(root,item.cameraId))
      throw new Error("event_preroll_expired");
    await link(staging,dest);
  } finally { await unlink(staging); }
}

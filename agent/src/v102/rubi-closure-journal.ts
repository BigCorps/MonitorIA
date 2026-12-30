/**
 * Contemporaneous observation of the existing FFmpeg segment muxer.
 * NOT a civil clock, a camera timestamp, an independent authority, a receipt
 * or a proof of visit coverage. Never translate these observations into
 * RegistroCaptura("captura_independente_contemporanea").
 */
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, lstat, open, readdir, statfs, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EPOCH = /^[0-9a-f-]{36}\.jsonl$/;
const MAX_JOURNAL = 64 * 1024 * 1024; // per camera, includes prior epochs; never auto-delete
const MAX_SEGMENT = 32 * 1024 * 1024; // hash in 64 KiB blocks; no extra media copy
const MAX_LINE = 512;
const MAX_QUEUE = 8;
const MIN_FREE = 22 * 1024 ** 3;
type Anchor = { wallMs: number; monoUs: number };
type Options = {
  cameraId: string; directory: string; prefix: string;
  protect: (paths: string[]) => () => void;
  report: () => void;
  clock?: () => Anchor;
  /** Dependency seam for isolated tests; CameraTimeline never overrides it. */
  readFilesystem?: (dir:string) => Promise<{bsize:number;bavail:number}>;
};
const active = new Set<string>();
const clock = (): Anchor => ({wallMs: Date.now(), monoUs: Math.round(performance.now() * 1000)});
const validAnchor = (a: Anchor) => Number.isSafeInteger(a.wallMs) && a.wallMs > 0 &&
  Number.isSafeInteger(a.monoUs) && a.monoUs >= 0;
function continuous(a: Anchor, b: Anchor) {
  return validAnchor(a) && validAnchor(b) && b.monoUs >= a.monoUs &&
    b.wallMs >= a.wallMs && Math.abs((b.wallMs-a.wallMs)*1000-(b.monoUs-a.monoUs)) <= 250000;
}
export function rubiClosureEnabled(cameraId: string, configured = process.env.MONITORIA_RUBI_CLOSURE_CAMERA_IDS ?? "") {
  const ids = configured.split(",");
  return process.platform === "linux" && ids.length === 2 && ids.every(x => ID.test(x)) &&
    ids[0] !== ids[1] && ids.includes(cameraId);
}
async function space(dir: string, readFilesystem:NonNullable<Options["readFilesystem"]>) {
  const s = await readFilesystem(dir);
  const free = Number(s.bsize) * Number(s.bavail);
  if (!Number.isSafeInteger(free) || free < MIN_FREE + 65536) throw new Error("space");
}
function fixedUs(s: string) {
  const m = /^(0|[1-9][0-9]{0,8})\.([0-9]{6})$/.exec(s);
  if (!m) throw new Error("csv");
  const v = Number(m[1])*1000000+Number(m[2]);
  if (!Number.isSafeInteger(v)) throw new Error("csv");
  return v;
}
const fingerprint = (s: {dev:bigint; ino:bigint; size:bigint; mtimeNs:bigint; ctimeNs:bigint}) =>
  [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join("/");
async function hashClosed(file: string) {
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await fd.stat({bigint:true});
    if (!before.isFile() || before.nlink !== 1n || before.size < 752n || before.size > BigInt(MAX_SEGMENT)) throw new Error("source");
    const h = createHash("sha256"), buf = Buffer.alloc(65536);
    let pos = 0;
    while (pos < Number(before.size)) {
      const {bytesRead} = await fd.read(buf,0,Math.min(buf.length, Number(before.size)-pos),pos);
      if (bytesRead <= 0) throw new Error("source");
      h.update(buf.subarray(0,bytesRead)); pos += bytesRead;
    }
    const after = await fd.stat({bigint:true}), named = await lstat(file,{bigint:true});
    if (!named.isFile() || fingerprint(before)!==fingerprint(after) || fingerprint(after)!==fingerprint(named)) throw new Error("changed");
    return {bytes:pos,sha256:h.digest("hex")};
  } finally { await fd.close(); }
}

/** Every observed row belongs to this one spawn/prefix; nothing backfilled. */
export function beginRubiClosureJournal(options: Options) {
  const directory = path.resolve(options.directory), key = directory;
  if (!ID.test(options.cameraId) || !/^[0-9]{13}-$/.test(options.prefix) ||
      path.basename(directory) !== options.cameraId || active.has(key)) return null;
  const now = options.clock ?? clock, born = now();
  const readFilesystem=options.readFilesystem??statfs;
  if (!validAnchor(born)) return null;
  const epoch = randomUUID(), journalDir = path.join(directory,".rubi-closure-v1");
  let fd: FileHandle|null = null, total = 0, previous = "0".repeat(64);
  let partial = "", seq = 0, lastStart = -1, queued = 0;
  let ended = false, failed = false, chain = Promise.resolve(), lastClock = born;
  active.add(key);
  function fail() {
    if (failed) return;
    failed = true;
    try { options.report(); } catch { /* never disturb the legacy capture */ }
  }
  async function prepare() {
    if (fd) return;
    // No persistent writes on insufficient margin or unknown storage.
    await Promise.all([space("/",readFilesystem),space(directory,readFilesystem)]);
    const parent = await lstat(directory);
    if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid?.()) throw new Error("directory");
    await mkdir(journalDir,{mode:0o700}).catch(e=>{if(e?.code!=="EEXIST")throw e;});
    const d = await lstat(journalDir);
    if(!d.isDirectory() || d.isSymbolicLink() || d.uid!==process.getuid?.() || (d.mode&0o777)!==0o700) throw new Error("directory");
    const entries=await readdir(journalDir,{withFileTypes:true});
    if(entries.length>=2048)throw new Error("cap");
    for(const e of entries) {
      if(!e.isFile()||!EPOCH.test(e.name))throw new Error("directory");
      const st=await lstat(path.join(journalDir,e.name));
      if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid?.()||(st.mode&0o777)!==0o600)throw new Error("directory");
      total+=st.size;
      if(total>=MAX_JOURNAL)throw new Error("cap");
    }
    fd=await open(path.join(journalDir,epoch+".jsonl"),"wx",0o600);
    for(const dir of [journalDir,directory]){
      const h=await open(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
      try{await h.sync();}finally{await h.close();}
    }
  }
  function record(line: string, observed: Anchor) {
    if (!continuous(lastClock,observed)) throw new Error("clock");
    lastClock = observed;
    const parts=line.split(",");
    const expected=options.prefix+String(seq).padStart(6,"0")+".ts";
    if(parts.length!==3 || seq>999999 || parts[0]!==expected)throw new Error("sequence");
    const from=fixedUs(parts[1]!), to=fixedUs(parts[2]!);
    if(from<lastStart||to<=from||to-from>60_000_000)throw new Error("interval");
    lastStart=from;
    const number=seq++;
    if(queued>=MAX_QUEUE)throw new Error("backlog");
    const file=path.join(directory,expected);
    const release=options.protect([file]); queued++;
    chain=chain.then(async()=>{
      try {
        if(failed)return;
        await prepare();
        const src=await hashClosed(file);
        const sealed=now();
        if(!continuous(observed,sealed)||sealed.monoUs-observed.monoUs>10_000_000)throw new Error("seal");
        if(failed)return;
        await Promise.all([space("/",readFilesystem),space(directory,readFilesystem)]);
        // JSONL hash chain is an integrity aid, NOT authentication. No source
        // URI, configuration, pixels, path or authority key is persisted.
        const payload={kind:"rubi_segment_close_observation_v1",cameraId:options.cameraId,
          epoch,sequence:number,segment:expected,relativeStartUs:from,relativeEndUs:to,
          spawnObserved:born,closeObserved:observed,hashObserved:sealed,bytes:src.bytes,
          generationSha256:src.sha256,previous,independentCivilProof:false};
        const digest=createHash("sha256").update(JSON.stringify(payload)).digest("hex");
        const row=Buffer.from(JSON.stringify({...payload,digest})+"\n","utf8");
        if(total+row.length>MAX_JOURNAL)throw new Error("cap");
        // Sequential append: no rewrite/backfill; incomplete final row on
        // process death is not a receipt and must be rejected by any reader.
        const {bytesWritten}=await fd!.write(row,0,row.length,null);
        if(bytesWritten!==row.length)throw new Error("write");
        await fd!.sync();
        total+=row.length; previous=digest;
      } catch {fail();}
      finally {queued--; try{release();}catch{/* optional observer */}}
    });
  }
  function ingest(chunk: Buffer) {
    if(ended||failed)return;
    try {
      if(!Buffer.isBuffer(chunk)||chunk.length>MAX_LINE*MAX_QUEUE||chunk.some(b=>b!==10&&(b<32||b>126)))throw new Error("chunk");
      const observed=now();
      const combined=partial+chunk.toString("ascii"), lines=combined.split("\n");
      partial=lines.pop()!;
      if(partial.length>MAX_LINE)throw new Error("line");
      for(const line of lines){if(line.length>MAX_LINE)throw new Error("line");record(line,observed);}
    } catch {fail();}
  }
  function finish() {
    if(ended)return chain;
    ended=true;
    if(partial)fail();
    chain=chain.then(async()=>{try{if(fd)await fd.close();}catch{fail();}finally{active.delete(key);}});
    return chain;
  }
  return {ingest,finish,fail};
}

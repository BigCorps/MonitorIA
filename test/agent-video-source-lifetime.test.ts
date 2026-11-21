import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CircularClipBuffer } from "../agent/src/clip-buffer.js";
import { installV103EarlyEvidencePinning } from "../agent/src/v103/early-evidence-pinning.js";
import { CameraTimeline, withEvidenceWorker } from "../agent/src/v102/timeline.js";
import { GlobalVideoDiskBudget, protectVideoFiles, isVideoPathProtected, removeVideoPathWhenUnused, removeVideoPathIfUnused, withProtectedVideoFiles } from "../agent/src/v102/disk-budget.js";
import { VideoWorkLimiter, withVideoWorkSlot } from "../agent/src/v102/video-work-limiter.js";
import { runFfmpeg } from "../agent/src/v102/ffmpeg-process.js";

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise<void>(r => setImmediate(r));
async function waitFile(file: string) { for (let i=0;i<500;i++) { try { await stat(file); return; } catch { await new Promise(r=>setTimeout(r,10)); } } throw new Error("readiness_timeout"); }
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "monitoria-lifetime-"));
  const directory = path.join(root, "clip-buffer", "synthetic");
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, "source.ts"); await writeFile(file, "synthetic evidence");
  const now = Date.now();
  const timeline = new CameraTimeline({ cameraId:"synthetic",cameraName:"synthetic",ffmpegPath:"unused",rtspUrl:"",captureIntervalSeconds:5,log:()=>{} });
  const internal = timeline as any;
  Object.assign(internal,{ directory, dataRoot:root, evidenceRoot:path.join(root,"event-video-evidence","synthetic") });
  internal.waitForSegments=async()=>[{path:file,name:"source.ts",bytes:18,startedAt:now,modifiedAt:now+1000}];
  const request = {
    assetId: "synthetic",
    signedUrl: "https://example.invalid/synthetic",
    storagePath: "synthetic/clip.mp4",
    uploadExpiresAt: new Date(now + 60000).toISOString(),
    requestId: "lifetime",
    eventId: "event",
    clipStartsAt: new Date(now).toISOString(),
    clipEndsAt: new Date(now + 1000).toISOString(),
    durationSeconds: 1,
  };
  return {root,directory,file,timeline,internal,request};
}

test("backlog protege fontes contra ENOENT até o worker terminar", async () => {
  process.env.MONITORIA_LOCAL_VIDEO_CONCURRENCY="1";
  const f=await fixture(); const hold=deferred();const entered=deferred();const running=deferred();const finish=deferred();
  const blocker=withEvidenceWorker(async()=>{entered.resolve();await hold.promise;});await entered.promise;
  f.internal.buildClipFromSegments=async()=>{running.resolve();await finish.promise;assert.equal(await readFile(f.file,"utf8"),"synthetic evidence");return {path:f.file};};
  const build=f.timeline.buildClip(f.request);await tick();
  await new GlobalVideoDiskBudget(f.root).prune(Infinity);await access(f.file);
  hold.resolve();await running.promise;
  let removed=false;const removal=removeVideoPathWhenUnused(f.directory,async()=>{removed=true;await rm(f.directory,{recursive:true,force:true});});
  await tick();assert.equal(removed,false);finish.resolve();await Promise.all([build,blocker,removal]);assert.equal(removed,true);
  await rm(f.root,{recursive:true,force:true});
});

test("poda revalida leases adquiridos depois da varredura",async()=>{
  const f=await fixture();const budget:any=new GlobalVideoDiskBudget(f.root);const limits=budget.limits.bind(budget);let release=()=>{};
  budget.limits=async()=>{release=protectVideoFiles([f.file]);return limits();};
  await budget.prune(Infinity);await access(f.file);release();budget.limits=limits;
  await budget.prune(Infinity);await assert.rejects(access(f.file));await rm(f.root,{recursive:true,force:true});
});

test("remoção reservada impede novo leitor durante rm; referências sobrepostas são contadas",async()=>{
  const f=await fixture();const hold=deferred();const started=deferred();
  const deleting=removeVideoPathIfUnused(f.directory,async()=>{started.resolve();await hold.promise;await rm(f.directory,{recursive:true,force:true});});await started.promise;
  assert.throws(()=>protectVideoFiles([f.file]),/video_source_removing/);hold.resolve();assert.equal(await deleting,true);
  const a=protectVideoFiles([f.directory]);const b=protectVideoFiles([f.file]);a();a();assert.equal(isVideoPathProtected(f.file),true);b();assert.equal(isVideoPathProtected(f.file),false);await rm(f.root,{recursive:true,force:true});
});

test("cancelamento na fila remove espera sem liberar outro worker nem fontes de leitores ativos",async()=>{
  const f=await fixture();const limiter=new VideoWorkLimiter(()=>1);const release=await limiter.acquire();const abort=new AbortController();
  const pending=withProtectedVideoFiles([f.file],()=>withVideoWorkSlot(limiter,async()=>assert.fail("cancelled job admitted"),abort.signal));
  assert.equal(isVideoPathProtected(f.file),true);abort.abort();await assert.rejects(pending,/cancel/);
  assert.equal(limiter.pendingCount,0);assert.equal(limiter.activeCount,1);assert.equal(isVideoPathProtected(f.file),false);release();
  assert.equal(await withVideoWorkSlot(limiter,async()=>"recovered"),"recovered");await rm(f.root,{recursive:true,force:true});
});

for (const mode of ["timeout","cancel"] as const) test(`${mode}: SIGKILL encerra filho resistente antes de liberar lease e slot`,{timeout:10000,skip:process.platform==="win32"},async()=>{
  const f=await fixture();const ready=path.join(f.root,"ready");const term=path.join(f.root,"term");const abort=new AbortController();const limiter=new VideoWorkLimiter(()=>1);
  const script=`const fs=require('node:fs');process.on('SIGTERM',()=>fs.writeFileSync(${JSON.stringify(term)},'term'));fs.writeFileSync(${JSON.stringify(ready)},String(process.pid));setInterval(()=>{},1000);`;
  const work=withProtectedVideoFiles([f.file],()=>withVideoWorkSlot(limiter,()=>runFfmpeg(process.execPath,["-e",script],mode==="timeout"?700:5000,abort.signal,300),abort.signal));
  const rejected=assert.rejects(work,/excedeu|cancel/);await waitFile(ready);const pid=Number(await readFile(ready,"utf8"));if(mode==="cancel")abort.abort();await waitFile(term);
  assert.equal(isVideoPathProtected(f.file),true);assert.equal(limiter.activeCount,1);
  let removed=false;const removal=removeVideoPathWhenUnused(f.directory,async()=>{removed=true;await rm(f.directory,{recursive:true,force:true});});
  await tick();assert.equal(removed,false);await rejected;assert.throws(()=>process.kill(pid,0));await removal;assert.equal(limiter.activeCount,0);assert.equal(isVideoPathProtected(f.file),false);
  assert.equal(await withVideoWorkSlot(limiter,async()=>"ok"),"ok");await rm(f.root,{recursive:true,force:true});
});

test("stop cancela trabalho na fila, libera fontes e não admite o encode",async()=>{
  const f=await fixture();const hold=deferred();const entered=deferred();process.env.MONITORIA_LOCAL_VIDEO_CONCURRENCY="1";
  const blocker=withEvidenceWorker(async()=>{entered.resolve();await hold.promise;});await entered.promise;
  f.internal.buildClipFromSegments=async()=>assert.fail("stopped encode admitted");
  const pending=f.timeline.buildClip(f.request);const rejected=assert.rejects(pending,/cancel|abort/i);await tick();await f.timeline.stop();await rejected;
  assert.equal(isVideoPathProtected(f.file),false);hold.resolve();await blocker;await rm(f.root,{recursive:true,force:true});
});

test("erro de spawn libera slot e permite recuperação",async()=>{
  const limiter=new VideoWorkLimiter(()=>1);await assert.rejects(withVideoWorkSlot(limiter,()=>runFfmpeg("/missing/monitoria-ffmpeg",[],100)),/ENOENT/);assert.equal(limiter.activeCount,0);assert.equal(await withVideoWorkSlot(limiter,async()=>42),42);
});


test("remoção explícita de .pinning espera o builder público durante backlog e uso ativo", async () => {
  installV103EarlyEvidencePinning();
  const f = await fixture();
  // Regression: the backend event UUID must NOT be used as the local pinning directory key.
  const directory = path.join(f.internal.evidenceRoot, "event.pinning");
  await mkdir(directory, { recursive: true });
  const source = path.join(directory, "source.ts"); await writeFile(source, "pinned evidence");
  const startedAt = Date.parse(f.request.clipStartsAt);
  await writeFile(path.join(directory, "manifest.json"), JSON.stringify({ version: 1, eventId: "event", segments: [{file:"source.ts",name:"source.ts",startedAt,modifiedAt:startedAt+1000}] }));
  const buffer = new CircularClipBuffer({cameraId:"synthetic",cameraName:"synthetic",ffmpegPath:"unused",rtspUrl:"",log:()=>{}});
  (buffer as any).timeline = f.timeline;
  const hold = deferred(), entered = deferred(), running = deferred(), finish = deferred();
  process.env.MONITORIA_LOCAL_VIDEO_CONCURRENCY = "1";
  const blocker = withEvidenceWorker(async () => { entered.resolve(); await hold.promise; }); await entered.promise;
  f.internal.buildClipFromSegments = async (_request: unknown, selected: Array<{path: string}>) => { running.resolve(); await finish.promise; assert.equal(selected[0]?.path, source, "clip must read local Agent pinning, not cloud ID / rolling buffer"); assert.equal(await readFile(source,"utf8"),"pinned evidence"); return {path:source}; };
  const build = buffer.buildClip({...f.request,eventId:"cloud-event-distinct-from-local",agentEventId:"event"});
  for(let i=0;i<100&&!isVideoPathProtected(source);i++) await new Promise(r=>setTimeout(r,5));
  assert.equal(isVideoPathProtected(source),true);
  let removed = false; const removal = buffer.removePreservedClip("event").then(()=>{removed=true;});
  await tick(); assert.equal(removed,false); await access(source);
  hold.resolve(); await running.promise; await tick(); assert.equal(removed,false); finish.resolve();
  await Promise.all([blocker,build,removal]); await assert.rejects(access(source));
  // The public buffer must propagate cancellation through its pinned wrapper.
  const abort = new AbortController(); abort.abort(); await assert.rejects(buffer.buildClip({...f.request,signal:abort.signal}),/abort/i);
  await rm(f.root,{recursive:true,force:true});
});

test("preservação, recuperação e remoção do mesmo evento não colidem com capacidade dois", async () => {
  const f = await fixture(); process.env.MONITORIA_LOCAL_VIDEO_CONCURRENCY = "2";
  const entered = deferred(), finish = deferred(); let encodes = 0;
  f.internal.buildPinnedClip = async (_request: unknown, selected: Array<{path:string}>) => {
    encodes++; entered.resolve(); await finish.promise; await access(selected[0]!.path);
    const work = path.join(f.root,"built"); await mkdir(work,{recursive:true});
    const output = path.join(work,"clip.mp4"); await writeFile(output,Buffer.alloc(12000));
    return {path:output,byteSize:12000,durationSeconds:15};
  };
  const preserving = f.timeline.preserveEventClip("event",f.request.clipStartsAt,f.request.clipEndsAt);
  await entered.promise;
  const source = path.join(f.internal.evidenceRoot,"event.sources","0000-source.ts"); await access(source);
  const recovery = f.internal.recoverPreservedEvidence();
  let removed = false; const removal = f.timeline.removePreservedClip("event").then(()=>{removed=true;});
  await tick(); assert.equal(encodes,1);assert.equal(removed,false);await access(source);
  finish.resolve(); await Promise.all([preserving,recovery,removal]);assert.equal(encodes,1);await assert.rejects(access(source));
  process.env.MONITORIA_LOCAL_VIDEO_CONCURRENCY = "1";await rm(f.root,{recursive:true,force:true});
});

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { type FileHandle,open,mkdir,mkdtemp,readFile,writeFile,truncate,readdir,stat,utimes,rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { GlobalVideoDiskBudget, protectVideoFiles } from "../src/v102/disk-budget.js";
import { rememberedSegments, pinRemembered } from "../src/v102/event-preroll.js";
import { enableV104RtspContinuity } from "../src/v104/rtsp-continuity.js";
import { CameraTimeline } from "../src/v102/timeline.js";
import { CircularClipBuffer } from "../src/clip-buffer.js";
import { installV103EarlyEvidencePinning } from "../src/v103/early-evidence-pinning.js";
import { installV103TimelineSegmentTiming } from "../src/v103/timeline-segment-timing.js";
import { installV103ClipIntegrity } from "../src/v103/clip-integrity.js";

const MiB = 2**20;
const flag = "MONITORIA_CLOUD_EVENT_PREROLL";
const linux = {skip:process.platform!=="linux"};
const synthetic = {skip:process.platform!=="linux" || process.env.MONITORIA_TEST_PREROLL_MEDIA!=="1"};
const packet = Buffer.alloc(188*5,0x47);
async function setup(free = 3283) {
  enableV104RtspContinuity();
  const base=await mkdtemp(path.join(tmpdir(),"clip-cache-"));
  const camera=randomUUID(), install=randomUUID(), event=randomUUID();
  const root=path.join(base,install,"state");
  const live=path.join(root,"clip-buffer",camera);
  const evidence=path.join(root,"event-video-evidence",camera);
  const old=path.join(evidence,"older.pinning","pin.ts");
  const pin=path.join(evidence,event+".pinning");
  const start=Date.now()-40_000;
  const name=(i:number)=>start+"-"+String(i).padStart(6,"0")+".ts";
  const src=(i:number)=>path.join(live,name(i));
  await mkdir(live,{recursive:true});
  await mkdir(path.dirname(old),{recursive:true});
  await writeFile(old,"");
  await truncate(old,(free===3283 ? 2587 : 1274)*MiB);
  const changes: Record<string,string> = {
    MONITORIA_CLOUD_LIVE_HEADROOM:"1",MONITORIA_LINUX_PINNED_RETRY:"1",
    MONITORIA_CONFIG_DIR:root,MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID:camera,
    TMPDIR:base,[flag]:install+":"+camera
  };
  const env=new Map(Object.keys(changes).map(k=>[k,process.env[k]]));
  Object.assign(process.env,changes);
  const disk=new GlobalVideoDiskBudget(root,async()=>({blocks:5960,bavail:free,bsize:MiB}));
  async function put(i:number,data=packet,ms=start+(i+1)*3000){
    await writeFile(src(i),data);
    await utimes(src(i),ms/1000,ms/1000);
  }
  return {root,base,live,evidence,pin,old,camera,event,disk,start,name,src,put,
    candidates:async()=>rememberedSegments(live,await readdir(live)),
    prune:()=>disk.prune(Date.now()-900_000),
    cleanup:async()=>{
      for (const [k,v] of env) if(v===undefined) delete process.env[k]; else process.env[k]=v;
      await rm(base,{recursive:true,force:true});
    }};
}

for (const free of [3283,3504]) {
  test("pressure "+free+" MiB: save closed TS, leave open TS and evidence, no duplicate on disk",linux,async()=>{
    const s=await setup(free);
    try {
      await s.put(0); await s.put(1);
      await s.prune();
      assert.equal((await s.disk.stats()).reservedFreeBytes,4096*MiB);
      assert.equal((await s.disk.stats()).timelineEvictionsTotal,1);
      assert.deepEqual(await readdir(s.live),[s.name(1)]);
      assert.equal((await stat(s.old)).size,(free===3283 ? 2587 : 1274)*MiB);
      const cached=await s.candidates();
      assert.equal(cached.length,1);
      assert.equal(cached[0]!.name,s.name(0));
      await mkdir(s.pin);
      const dest=path.join(s.pin,s.name(0));
      await pinRemembered(cached[0]!,dest);
      assert.deepEqual(await readFile(dest),packet);
      await assert.rejects(pinRemembered(cached[0]!,dest),{code:"EEXIST"});
      await assert.rejects(pinRemembered(cached[0]!,path.join(s.evidence,s.name(0))));
      await s.put(0);
      assert.equal((await s.candidates()).length,0);
    } finally {await s.cleanup();}
  });
}
test("a partial write leaves no final TS and the next pin succeeds without replacing it",linux,async(t)=>{
  const s=await setup();
  try {
    await s.put(0); await s.put(1); await s.prune();
    const cached=(await s.candidates())[0]!;
    await mkdir(s.pin);
    const dest=path.join(s.pin,s.name(0));
    const probe=await open(path.join(s.base,"probe"),"wx");
    const proto=Object.getPrototypeOf(probe);
    await probe.close();
    const failing=t.mock.method(proto,"writeFile",async function(this:FileHandle,data:Buffer){
      await this.write(data,0,188,0);
      throw new Error("simulated_partial_write");
    });
    try { await assert.rejects(pinRemembered(cached,dest),/simulated_partial_write/); }
    finally { failing.mock.restore(); }
    assert.deepEqual(await readdir(s.pin),[]);
    await pinRemembered(cached,dest);
    const before=await stat(dest);
    await assert.rejects(pinRemembered(cached,dest),{code:"EEXIST"});
    assert.deepEqual(await readdir(s.pin),[s.name(0)]);
    assert.equal((await stat(dest)).ino,before.ino);
    assert.equal((await stat(dest)).nlink,1);
    assert.deepEqual(await readFile(dest),packet);
  } finally {await s.cleanup();}
});
test("a rewritten, now invalid TS cannot resurrect the previous bytes",linux,async()=>{
  const s=await setup();
  try {
    await s.put(0); await s.put(1); await s.prune();
    assert.equal((await s.candidates()).length,1);
    await s.put(0,Buffer.alloc(packet.length)); await s.prune();
    assert.equal((await s.candidates()).length,0);
  } finally {await s.cleanup();}
});
test("no reuse across installs, cameras, runs, expiry or disabled settings",linux,async()=>{
  const s=await setup();
  try {
    await s.put(0); await s.put(1); await s.prune();
    const scope=process.env[flag]!;
    assert.equal((await s.candidates()).length,1);
    for(const key of ["",randomUUID()+":"+s.camera,scope.split(":")[0]+":"+randomUUID()]){
      process.env[flag]=key; assert.equal((await s.candidates()).length,0);
    }
    process.env[flag]=scope;
    assert.equal(rememberedSegments(s.live,[(s.start+10)+"-000001.ts"]).length,0);
    const now=Date.now;
    try {Date.now=()=>s.start+95_000; assert.equal((await s.candidates()).length,0);}
    finally {Date.now=now;}
  } finally {await s.cleanup();}
});
test("unprotected invalid data, stale TS, open writer, protected source and emergency",linux,async()=>{
  const s=await setup();
  try {
    await s.put(0,Buffer.alloc(188*5));
    await s.put(1,packet,s.start-91_000);
    await s.put(2); await s.put(3);
    const release=protectVideoFiles([s.src(2)]);
    try {await s.prune(); assert.equal((await s.candidates()).length,0);
      assert.equal((await stat(s.src(2))).size,packet.length);}
    finally {release();}
    // Normal pruning cannot clear a durable pin. In the legacy final ENOSPC
    // stage only active protections/receipt holds are unconditional.
    assert.ok((await stat(s.old)).size);
    await writeFile(path.join(s.evidence,".receipt-hold-v1"),"");
    await s.disk.releaseForEventPressure();
    assert.equal((await s.candidates()).length,0);
    assert.deepEqual(await readdir(s.live),[]);
    assert.ok((await stat(s.old)).size);
  } finally {await s.cleanup();}
});
test("no changes with new option off or insufficient room for queue",linux,async()=>{
  for(const free of [3283,2111]){
    const s=await setup(free);
    try {
      if(free===3283) delete process.env[flag];
      await s.put(0); await s.put(1); await s.prune();
      assert.deepEqual(await readdir(s.live),[]);
      assert.equal(rememberedSegments(s.live,[s.name(1)]).length,0);
    } finally {await s.cleanup();}
  }
});
test("newest closed TS fit in the 16 MiB pool",linux,async()=>{
  const s=await setup();
  try {
    const large=Buffer.alloc(Math.floor(2*MiB/188)*188,0x47);
    for(let i=0;i<11;i++) await s.put(i,large);
    await s.prune();
    const all=await s.candidates();
    assert.equal(all.length,8);
    assert.equal(all.reduce((sum,x)=>sum+x.bytes,0)<=16*MiB,true);
    assert.equal(all.at(-1)?.name,s.name(9));
  } finally {await s.cleanup();}
});

test("closed TS rescued across prune reach an ordinary event MP4 once, a real hole rejects",synthetic,async()=>{
  const previous=process.env.MONITORIA_FFPROBE_PATH;
  const ff=process.env.MONITORIA_FFMPEG_PATH||"/usr/bin/ffmpeg";
  const fp=previous||"/usr/bin/ffprobe";
  process.env.MONITORIA_FFPROBE_PATH=fp;
  installV103TimelineSegmentTiming();
  // Only the movement detector's frame trigger is simulated. No RTSP or network.
  (CameraTimeline.prototype as any).captureAt=async(capturedAt:string)=>({capturedAt});
  installV103EarlyEvidencePinning();
  installV103ClipIntegrity();
  try {
    for (const missing of [false,true]){
      const s=await setup();
      try {
        const options={cameraId:s.camera,cameraName:"synthetic",rtspUrl:"",ffmpegPath:ff,log:()=>{},captureIntervalSeconds:1};
        const timeline=Object.assign(new CameraTimeline(options) as any,{directory:s.live,dataRoot:s.root,evidenceRoot:s.evidence});
        const buffer=Object.assign(new CircularClipBuffer(options) as any,{timeline});
        await buffer.start();
        execFileSync(ff,["-nostdin","-loglevel","error","-f","lavfi","-i","testsrc2=size=192x108:rate=12",
          "-t","24","-an","-c:v","libx264","-threads","1","-g","36","-keyint_min","36","-sc_threshold","0","-bf","0",
          "-f","segment","-segment_format","mpegts","-segment_time","3","-reset_timestamps","1",path.join(s.live,s.start+"-%06d.ts")]);
        const iso=(n:number)=>new Date(s.start+n*1000).toISOString();
        const originals=[];
        for(let i=0;i<8;i++){
          originals.push(await readFile(s.src(i)));
          const date=new Date(iso((i+1)*3));
          await utimes(s.src(i),date,date);
        }
        if (missing) await rm(s.src(2));
        await s.prune();
        // With the hole the TS immediately before it has no direct successor.
        // Defer that TS and the open one only. Later closed segments still qualify.
        assert.equal((await s.candidates()).length,missing?5:7);
        if (missing) assert.deepEqual((await readdir(s.live)).sort(),[s.name(1),s.name(7)]);
        await timeline.captureAt(iso(3),{prefix:s.event+"-start"});
        await timeline.captureAt(iso(16),{prefix:s.event+"-end"});
        const info=JSON.parse(await readFile(path.join(s.pin,"manifest.json"),"utf8"));
        assert.equal(info.segments.length,new Set(info.segments.map((x:any)=>x.name)).size);
        if(!missing) for(let i=0;i<6;i++) assert.deepEqual(await readFile(path.join(s.pin,s.name(i))),originals[i]);
        const request={cameraId:s.camera,requestId:randomUUID(),eventId:randomUUID(),agentEventId:s.event,
          clipStartsAt:iso(0),clipEndsAt:iso(18),durationSeconds:18};
        if (missing) {
          await assert.rejects(buffer.buildClip(request),/ordinary_segment_gap/);
        } else {
          const clip=await buffer.buildClip(request);
          const frames=execFileSync(fp,["-v","error","-count_frames","-select_streams","v:0",
             "-show_entries","stream=nb_read_frames","-of","csv=p=0",clip.path],{encoding:"utf8"});
          assert.equal(Number(frames.trim()),216);
          assert.equal(clip.transcoded,false);
        }
      } finally {await s.cleanup();}
    }
  } finally {if(previous===undefined)delete process.env.MONITORIA_FFPROBE_PATH;else process.env.MONITORIA_FFPROBE_PATH=previous;}
});

for (const initial of [0, 256 * 1024]) {
  test("writer closes between scan and prune, initial bytes "+initial,linux,async()=>{
    const s = await setup(3252);
    try {
      await s.put(0,Buffer.alloc(initial));
      // readFilesystem runs after walkFiles. Finish this file and create
      // its successor during that exact interval, without racing a timer.
      const disk = new GlobalVideoDiskBudget(s.root,async()=>{
        await s.put(0,packet,s.start+3200);
        await s.put(1);
        return {blocks:5960,bavail:3252,bsize:MiB};
      });
      await disk.prune(Date.now()-900_000);
      assert.deepEqual(await readFile(s.src(0)),packet);
      assert.deepEqual(await s.candidates(),[]);
      await s.prune();
      const items = await s.candidates();
      assert.equal(items.length,1);
      assert.equal(items[0]?.name,s.name(0));
      await mkdir(s.pin);
      await pinRemembered(items[0]!,path.join(s.pin,s.name(0)));
      assert.deepEqual(await readFile(path.join(s.pin,s.name(0))),packet);
    } finally { await s.cleanup(); }
  });
}

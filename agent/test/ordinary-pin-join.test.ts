import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { CircularClipBuffer } from "../src/clip-buffer.js";
import { CameraTimeline } from "../src/v102/timeline.js";
import { installV103ClipIntegrity } from "../src/v103/clip-integrity.js";
import { installV103EarlyEvidencePinning } from "../src/v103/early-evidence-pinning.js";
import { installV103TimelineSegmentTiming } from "../src/v103/timeline-segment-timing.js";

test("ordinary event: a closed four-second GOP after a pinned predecessor", {
  skip: process.platform !== "linux" || process.env.MONITORIA_TEST_PREROLL_MEDIA !== "1",
}, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "pin-join-"));
  const cameraId = randomUUID(), event = randomUUID();
  const evidence = path.join(root,"event-video-evidence",cameraId);
  const pins = path.join(evidence,event+".pinning"), live = path.join(root,"clip-buffer",cameraId);
  const ff = process.env.MONITORIA_FFMPEG_PATH || "/usr/bin/ffmpeg";
  const probe = process.env.MONITORIA_FFPROBE_PATH || "/usr/bin/ffprobe";
  const env = { MONITORIA_LINUX_PINNED_RETRY:"1", MONITORIA_FFPROBE_PATH:probe,
    MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID:cameraId, TMPDIR:root };
  const original = new Map(Object.keys(env).map(key=>[key,process.env[key]]));
  Object.assign(process.env,env);
  try {
    installV103TimelineSegmentTiming();
    installV103EarlyEvidencePinning();
    installV103ClipIntegrity();
    await mkdir(pins,{recursive:true});
    await mkdir(live,{recursive:true});
    const start = Date.now()-50_000;
    const options = {cameraId,cameraName:"synthetic",rtspUrl:"",ffmpegPath:ff,log:()=>{},captureIntervalSeconds:1};
    const timeline = new CameraTimeline(options);
    Object.assign(timeline,{directory:live,dataRoot:root,evidenceRoot:evidence});
    const buffer = new CircularClipBuffer(options) as any;
    buffer.timeline=timeline;
    const iso = (s:number)=>new Date(start+s*1000).toISOString();
    const name = (i:number)=>start+"-"+String(i).padStart(6,"0")+".ts";
    execFileSync(ff,["-nostdin","-loglevel","error","-f","lavfi","-i","testsrc2=size=192x108:rate=12",
      "-t","24","-an","-c:v","libx264","-threads","1","-g","48","-keyint_min","48","-sc_threshold","0",
      "-bf","0","-f","segment","-segment_format","mpegts","-segment_time","4","-reset_timestamps","1",
      path.join(live,start+"-%06d.ts")]);
    const segments = [];
    for (let i=0;i<6;i++) {
      const file = path.join(live,name(i));
      const end = start + (i+1)*4000;
      const date = new Date(end);
      await utimes(file,date,date);
      if (i<3) {
        segments.push({file:name(i),name:name(i),bytes:(await stat(file)).size,
          modifiedAt:end,startedAt:end-4000});
        await rename(file,path.join(pins,name(i)));
      }
    }
    const manifest = path.join(pins,"manifest.json");
    const data = JSON.stringify({version:1,eventId:event,segments});
    await writeFile(manifest,data);
    const build = ()=>buffer.buildClip({cameraId,requestId:randomUUID(),eventId:randomUUID(),agentEventId:event,
      clipStartsAt:iso(0),clipEndsAt:iso(20),durationSeconds:20});
    await t.test("no duplicate or missing frames across the join",async()=>{
      const clip = await build();
      const frames = execFileSync(probe,["-v","error","-count_frames","-select_streams","v:0",
        "-show_entries","stream=nb_read_frames","-of","csv=p=0",clip.path],{encoding:"utf8"});
      assert.equal(Number(frames.trim()),240);
      assert.equal(await readFile(manifest,"utf8"),data);
    });
    await t.test("a real one-second interruption rejects even with consecutive indices",async()=>{
      const delta = new Date(start+17_000);
      const original = new Date(start+16_000);
      await utimes(path.join(live,name(3)),delta,delta);
      try { await assert.rejects(build(),/ordinary_segment_gap/); }
      finally { await utimes(path.join(live,name(3)),original,original); }
    });
    await t.test("missing predecessor still rejects even with extra footage",async()=>{
      await rm(path.join(pins,name(2)));
      await assert.rejects(build(),/ordinary_segment_gap/);
    });
  } finally {
    for (const [key,value] of original) if(value===undefined) delete process.env[key]; else process.env[key]=value;
    await rm(root,{recursive:true,force:true});
  }
});

// Exact deltas of the four provisional starts and two ordinal jumps.
// Synthetic segments only. The event can still have a short tail.
test("ordinary pinned join agrees with measured frame times, not the nominal window", {
  skip: process.platform !== "linux" || process.env.MONITORIA_TEST_PREROLL_MEDIA !== "1",
}, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "variable-join-"));
  const cameraId = randomUUID();
  const ff = process.env.MONITORIA_FFMPEG_PATH || "/usr/bin/ffmpeg";
  const probe = process.env.MONITORIA_FFPROBE_PATH || "/usr/bin/ffprobe";
  const saved=process.env.MONITORIA_FFPROBE_PATH;
  process.env.MONITORIA_FFPROBE_PATH=probe;
  try {
    const tl = new CameraTimeline({cameraId,cameraName:"synthetic",rtspUrl:"",ffmpegPath:ff,log:()=>{},captureIntervalSeconds:1});
    const start=1_800_000_000_000;
    const iso=(ms:number)=>new Date(start+ms).toISOString();
    const request={requestId:randomUUID(),eventId:randomUUID(),clipStartsAt:iso(0),clipEndsAt:iso(10_000),durationSeconds:10};
    const name=(i:number)=>start+"-"+String(i).padStart(6,"0")+".ts";
    const samples=new Map<number,{path:string;bytes:number}>();
    for (const n of [2,4]) {
      const file=path.join(root,n+".ts");
      execFileSync(ff,["-nostdin","-v","error","-f","lavfi","-i","testsrc2=size=160x90:rate=15",
        "-t",String(n),"-an","-c:v","libx264","-threads","1","-g","30","-keyint_min","30",
        "-sc_threshold","0","-bf","0","-f","mpegts",file]);
      samples.set(n,{path:file,bytes:(await stat(file)).size});
    }
    function fixture(seconds:number,delta:number) {
      const ends=[2000,6000,6000+delta,6000+delta+4000];
      return ends.map((ms,i)=>({name:name(i),...samples.get(i===2?seconds:4)!,modifiedAt:start+ms,
        startedAt:i===2?start+ms-3000:start+(ends[i-1]??0)}));
    }
    const check=(a:ReturnType<typeof fixture>,pinned=true)=>tl["ordinaryClipWindow"](request,a,pinned);
    for(const [sec,delta] of [[4,4002.99],[2,1995.995],[4,4001.99],[4,3964.99]] as const) {
      await t.test("observed close interval "+delta+" ms",async()=>{
        const items=fixture(sec,delta), original=JSON.stringify(items);
        const r=await check(items);
        assert.equal(r[2]?.startedAt,r[1]?.modifiedAt);
        assert.equal(r[2]?.modifiedAt,items[2]?.modifiedAt);
        assert.equal(JSON.stringify(items),original);
      });
    }
    // The predecessor may become available after the first pin was saved.
    // Its close is before the requested start and outside the assembled list.
    const edgeRequest={...request,clipStartsAt:iso(6500),clipEndsAt:iso(11500),durationSeconds:5};
    const edge=(a:ReturnType<typeof fixture>)=>tl["ordinaryClipWindow"](edgeRequest,a,true);
    for(const [seconds,delta] of [[4,4003],[2,1996]] as const) {
      await t.test("provisional first TS with recovered predecessor "+seconds+"s",async()=>{
        const a=fixture(seconds,delta), before=JSON.stringify(a);
        const window=await edge(a);
        assert.equal(window[0]?.name,a[2]?.name);
        assert.equal(window[0]?.startedAt,a[1]?.modifiedAt);
        assert.equal(JSON.stringify(a),before);
      });
    }
    await t.test("an inconsistent first TS or a second correction cannot pass",async()=>{
      await assert.rejects(edge(fixture(2,2067)),/ordinary_segment_gap/);
      const a=fixture(2,1996);
      a[3]!.startedAt=a[3]!.modifiedAt-3000;
      await assert.rejects(edge(a),/ordinary_segment_gap/);
    });
    for (const delta of [3993.99,4015.99]) {
      await t.test("missing ordinal within "+delta+" ms still fails",async()=>{
        const parts=fixture(4,delta);
        parts[2]!.name=name(3);
        parts[3]!.name=name(4);
        await assert.rejects(check(parts),/ordinary_segment_gap/);
      });
    }
    await t.test("another run or a measured non-provisional start still fails",async()=>{
      const a=fixture(4,4003);
      a[2]!.name=(start+1)+"-000002.ts";
      await assert.rejects(check(a),/ordinary_segment_gap/);
      const b=fixture(4,4003);
      b[2]!.startedAt+=3;
      await assert.rejects(check(b),/ordinary_segment_gap/);
    });
    await t.test("full missing frame or conflicting duration still fails",async()=>{
      for (const delta of [4067,3933,2000]) await assert.rejects(check(fixture(4,delta)),/ordinary_segment_gap/);
    });
    await t.test("untrusted or second provisional joins remain blocked",async()=>{
      await assert.rejects(check(fixture(4,4003),false),/ordinary_segment_gap/);
      const a=fixture(2,1996);
      a[3]!.startedAt=a[3]!.modifiedAt-3000;
      await assert.rejects(check(a),/ordinary_segment_gap/);
    });
    await t.test("missing frame inside the TS cannot be hidden by an unchanged end time",async()=>{
      const a=fixture(4,3998);
      const file=path.join(root,"hole.ts");
      execFileSync(ff,["-nostdin","-v","error","-f","lavfi","-i","testsrc2=size=160x90:rate=15:duration=4",
        "-vf","select='not(eq(n,23))'","-fps_mode","passthrough","-an","-c:v","libx264",
        "-threads","1","-g","30","-keyint_min","30","-sc_threshold","0","-bf","0","-f","mpegts",file]);
      a[2]!.path=file;
      a[2]!.bytes=(await stat(file)).size;
      await assert.rejects(check(a),/ordinary_segment_gap/);
    });
    await t.test("variable frame timestamps on the provisional boundary",async()=>{
      const a=fixture(4,3964.99);
      const file=path.join(root,"vfr.ts");
      execFileSync(ff,["-nostdin","-v","error","-f","lavfi","-i","testsrc2=size=160x90:rate=15:duration=4",
        "-vf","settb=1/1000,setpts='floor(N/3)*200+if(eq(mod(N,3),0),0,if(eq(mod(N,3),1),60,130))'",
        "-enc_time_base","1:1000","-fps_mode","passthrough","-an","-c:v","libx264",
        "-threads","1","-g","30","-keyint_min","30","-sc_threshold","0","-bf","0","-f","mpegts",file]);
      a[2]!.path=file;
      a[2]!.bytes=(await stat(file)).size;
      const r=await check(a);
      assert.equal(r[2]?.startedAt,r[1]?.modifiedAt);
    });
    await t.test("unreadable segment cannot fill the join",async()=>{
      const a=fixture(4,3998);
      a[2]!.path=path.join(root,"unreadable.ts");
      await writeFile(a[2]!.path,Buffer.alloc(a[2]!.bytes));
      await assert.rejects(check(a),/ordinary_segment_gap/);
    });
  } finally {
    if(saved===undefined) delete process.env.MONITORIA_FFPROBE_PATH;
    else process.env.MONITORIA_FFPROBE_PATH=saved;
    await rm(root,{recursive:true,force:true});
  }
});

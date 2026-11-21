import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, mkdtemp, readFile, rm, stat, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CameraTimeline, withEvidenceWorker } from "../agent/src/v102/timeline.js";
import { runFfmpeg } from "../agent/src/v102/ffmpeg-process.js";
import { GlobalVideoDiskBudget, isVideoPathProtected } from "../agent/src/v102/disk-budget.js";

// Explicit opt-in laboratory binary: no Agent service, camera or network.
const binary=process.env.MONITORIA_TEST_OPENH264_FFMPEG;
test("OpenH264: 125/310s, backlog, poda, cancelamento, timeout e recuperação durável",{skip:!binary&&"set MONITORIA_TEST_OPENH264_FFMPEG to an isolated OpenH264 binary",timeout:180000},async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"monitoria-openh264-"));
  const directory=path.join(root,"clip-buffer","synthetic");const evidence=path.join(root,"event-video-evidence","synthetic");
  await mkdir(directory,{recursive:true});await mkdir(evidence,{recursive:true});const source=path.join(directory,"synthetic.ts");
  const hash=async(file:string)=>createHash("sha256").update(await readFile(file)).digest("hex");
  const origin=Date.parse("2026-01-01T00:00:00Z");
  const timeline=new CameraTimeline({cameraId:"synthetic",cameraName:"synthetic",ffmpegPath:binary!,rtspUrl:"",captureIntervalSeconds:5,log:()=>{}});
  const internal=timeline as any;Object.assign(internal,{directory,dataRoot:root,evidenceRoot:evidence});
  process.env.MONITORIA_LOCAL_VIDEO_CONCURRENCY="1";
  const outputs:string[]=[];
  try {
    if(process.env.MONITORIA_TEST_SYNTHETIC_SOURCE) await copyFile(process.env.MONITORIA_TEST_SYNTHETIC_SOURCE,source);
    else assert.equal((await runFfmpeg(binary!,["-v","error","-f","lavfi","-i","testsrc2=size=1280x720:rate=12:duration=310","-an","-c:v","mpeg2video","-b:v","2400k","-threads","1","-y",source],60000)).code,0);
    const digest=await hash(source);const segment={path:source,name:"synthetic.ts",bytes:(await stat(source)).size,startedAt:origin,modifiedAt:origin+310000};
    internal.waitForSegments=async()=>[segment];
    const request=(id:string,seconds:number)=>({requestId:id,eventId:id,clipStartsAt:new Date(origin).toISOString(),clipEndsAt:new Date(origin+seconds*1000).toISOString(),durationSeconds:seconds});
    const original=internal.buildClipFromSegments.bind(internal);let active=0,max=0;const order:string[]=[];
    internal.buildClipFromSegments=async(req:any,segs:any,deadline?:number)=>{active++;max=Math.max(max,active);order.push(req.requestId);try{return await original(req,segs,deadline);}finally{active--;}};
    async function validate(file:string,seconds:number){
      const probe=await runFfmpeg(path.join(path.dirname(binary!),"ffprobe"),["-v","error","-show_entries","format=duration:stream=codec_name,width,height,avg_frame_rate","-of","json",file],10000);
      assert.equal(probe.code,0);const info=JSON.parse(probe.stdout);assert.equal(info.streams[0].codec_name,"h264");assert.equal(info.streams[0].height,720);assert.equal(info.streams[0].avg_frame_rate,"12/1");assert.ok(Math.abs(Number(info.format.duration)-seconds)<0.2);
      assert.equal((await runFfmpeg(binary!,["-v","error","-i",file,"-f","null","-"],30000)).code,0);
      assert.ok((await stat(file)).size>10000);console.log(JSON.stringify({seconds,bytes:(await stat(file)).size,probe:info}));
    }
    const first=timeline.buildClip(request("openh264-125",125));const second=timeline.buildClip(request("openh264-310",310));
    // Prune after both have passed discovery while either waiting or active.
    await new Promise(r=>setTimeout(r,100));await new GlobalVideoDiskBudget(root).prune(Infinity);await access(source);
    const built=await Promise.all([first,second]);assert.equal(max,1);assert.deepEqual(order,["openh264-125","openh264-310"]);
    for(let i=0;i<built.length;i++){outputs.push(path.dirname(built[i]!.path));await validate(built[i]!.path,i===0?125:310);}
    assert.equal(await hash(source),digest);
    await assert.rejects(withEvidenceWorker(()=>original(request("openh264-timeout",310),[segment],Date.now()+250)),/excedeu|deadline/);assert.equal(isVideoPathProtected(source),false);
    const cancel=new AbortController();const cancelled=timeline.buildClip({...request("openh264-cancel",310),signal:cancel.signal});const rejected=assert.rejects(cancelled,/cancel|abort/i);setTimeout(()=>cancel.abort(),150);await rejected;assert.equal(isVideoPathProtected(source),false);assert.equal(await hash(source),digest);
    // Failed preservation keeps source copies + manifest, then real recovery commits a valid MP4.
    internal.options.ffmpegPath=path.join(root,"missing-ffmpeg");
    const start=new Date(origin+3000).toISOString(),end=new Date(origin+123000).toISOString();
    await assert.rejects(timeline.preserveEventClip("recovery",start,end));
    const sources=path.join(evidence,"recovery.sources");const manifest=JSON.parse(await readFile(path.join(sources,"job.json"),"utf8"));assert.equal(manifest.segments.length,1);assert.equal(await hash(path.join(sources,manifest.segments[0].file)),digest);
    internal.options.ffmpegPath=binary;await internal.recoverPreservedEvidence();const preserved=await timeline.preservedClip("recovery");assert.ok(preserved);await validate(preserved.path,125);await assert.rejects(access(sources));assert.equal(await hash(source),digest);
    await timeline.removePreservedClip("recovery");await assert.rejects(access(preserved.path));
    // Failed/cancelled temporary outputs must not remain under their request prefixes.
    const temporary=path.join(os.tmpdir(),"MonitorIA","clips");const leftovers=await readdir(temporary);assert.equal(leftovers.some(n=>n.startsWith("openh264-timeout-")||n.startsWith("openh264-cancel-")),false);
  } finally {for(const dir of outputs)await rm(dir,{recursive:true,force:true});await rm(root,{recursive:true,force:true});}
});

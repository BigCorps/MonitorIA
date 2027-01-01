import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CircularClipBuffer } from "../src/clip-buffer.js";
import { CameraTimeline } from "../src/v102/timeline.js";
import { installV103EarlyEvidencePinning } from "../src/v103/early-evidence-pinning.js";
import { installV103ClipIntegrity } from "../src/v103/clip-integrity.js";
import { enableV104RtspContinuity } from "../src/v104/rtsp-continuity.js";
import { deferOrRemember } from "../src/v102/event-preroll.js";

test("late first frame: recover only existing TS and verify the decoded clip", {
  skip: process.platform!=="linux" || process.env.MONITORIA_TEST_PREROLL_MEDIA!=="1",
}, async t=>{
  const proto=CameraTimeline.prototype as any;
  proto.captureAt=async (iso:string)=>({capturedAt:iso});
  proto.preserveEventClip=async ()=>{};
  enableV104RtspContinuity();
  installV103EarlyEvidencePinning();
  installV103ClipIntegrity();
  const ff=process.env.MONITORIA_FFMPEG_PATH || "/usr/bin/ffmpeg";
  const probe=process.env.MONITORIA_FFPROBE_PATH || "/usr/bin/ffprobe";
  for (const available of [true,false]) {
    await t.test(available ? "earlier sources available" : "no earlier source",async()=>{
      const upper=await mkdtemp(path.join(tmpdir(),"shift-"));
      const cam=randomUUID(), installation=randomUUID(), evt=randomUUID();
      const root=path.join(upper,installation,"state");
      const evidence=path.join(root,"event-video-evidence",cam),live=path.join(root,"clip-buffer",cam);
      const epoch=Date.now()-76000;
      const iso=(n:number)=>new Date(epoch+n).toISOString();
      const env={MONITORIA_CONFIG_DIR:root, MONITORIA_CLOUD_LIVE_HEADROOM:"1",TMPDIR:upper,
        MONITORIA_LINUX_PINNED_RETRY:"1",MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID:cam,
        MONITORIA_CLOUD_EVENT_PREROLL:installation+":"+cam, MONITORIA_FFPROBE_PATH:probe};
      const saved=new Map(Object.keys(env).map(k=>[k,process.env[k]]));
      Object.assign(process.env,env);
      try {
        const o={cameraId:cam,cameraName:"synthetic",ffmpegPath:ff,rtspUrl:"",captureIntervalSeconds:1,log:()=>{}};
        const tl=new CameraTimeline(o);
        const buf=new CircularClipBuffer(o);
        await mkdir(live,{recursive:true}); await mkdir(evidence,{recursive:true});
        Object.assign(tl,{evidenceRoot:evidence,directory:live,dataRoot:root});
        const sample: Array<{path:string;name:string;modifiedAt:number;startedAt:number;bytes:number}>=[];
        const secs=[4,4,...Array.from({length:23},(_,i)=>i%2===0?4:2),2];
        const frames=secs.map((_,i)=>secs.slice(0,i+1).reduce((a,b)=>a+b)*15);
        execFileSync(ff,["-nostdin","-v","error","-f","lavfi","-i","testsrc2=size=160x90:rate=15",
          "-frames:v",String(frames.at(-1)),"-an","-c:v","libx264","-threads","1","-g","30","-keyint_min","30",
          "-sc_threshold","0","-bf","0","-f","segment","-segment_format","mpegts","-segment_frames",
          frames.slice(0,-1).join(","),"-segment_start_number","200","-reset_timestamps","1",path.join(live,(epoch-100000)+"-%06d.ts")]);
        let prior=epoch-5523;
        for(let i=0;i<secs.length;i++) {
          const name=String(epoch-100000)+"-"+String(200+i).padStart(6,"0")+".ts";
          const file=path.join(live,name);
          const d=new Date(epoch-5523+frames[i]!*1000/15-(i>=24?1:0));
          await utimes(file,d,d);
          const st=await stat(file);
          sample.push({path:file,name,modifiedAt:st.mtimeMs,startedAt:prior,bytes:st.size});
          prior=st.mtimeMs;
        }
        const hashes=(args:string[])=>execFileSync(ff,["-nostdin","-v","error","-xerror","-threads","1",...args,
          "-map","0:v:0","-fps_mode","passthrough","-f","framemd5","-"],{encoding:"utf8"})
          .trim().split("\n").filter(x=>!x.startsWith("#")).map(x=>x.split(",").at(-1)!.trim());
        const list=path.join(upper,"files.txt");
        await writeFile(list,sample.map(x=>"file '"+x.path+"'").join("\n")+"\n");
        const original=available ? hashes(["-f","concat","-safe","0","-i",list]) : [];
        if(available) assert.equal(original.length,1200);
        let closed=4;
        Object.assign(tl,{segments:async()=>sample.slice(3,closed)});
        for (const item of sample.slice(0,3)) {
          if(available || item===sample[2]) assert.equal(await deferOrRemember(root,{path:item.path,cameraId:cam,
            mtimeMs:item.modifiedAt,bytes:item.bytes}),false);
          await unlink(item.path);
        }
        Object.assign(buf,{timeline:tl});
        await buf.start();
        await tl.captureAt(iso(8194),{prefix:evt+"-extra"});
        closed=25;
        await tl.preserveEventClip(evt,iso(3000),iso(67942),310);
        closed=0;
        const manifest=path.join(evidence,evt+".pinning","manifest.json");
        const raw=await readFile(manifest,"utf8");
        const m=JSON.parse(raw);
        assert.equal(m.startedAt,iso(8194));
        assert.equal(m.endedAt,iso(67942));
        const head=m.segments[0].startedAt-epoch,tail=m.segments.at(-1).modifiedAt-epoch-70_000;
        const request={cameraId:cam,requestId:randomUUID(),eventId:randomUUID(),agentEventId:evt,
          assetId:randomUUID(),signedUrl:"",storagePath:"",uploadExpiresAt:iso(110000),
          clipStartsAt:iso(0),clipEndsAt:iso(70000),durationSeconds:70};
        const build=()=>buf.buildClip(request);
        if (!available) {
          assert.equal(m.segments.length,23);
          assert.ok(Math.abs(head-3477)<1 && Math.abs(tail-2476)<1);
          await assert.rejects(build(),/ordinary_segment_gap/);
        } else {
          assert.equal(m.segments.length,25);
          const clip=await build();
          const decoded=hashes(["-i",clip.path]);
          const first=original.indexOf(decoded[0]!);
          const last=first+decoded.length-1;
          const firstMs=first*1000/15-5523, endMs=(last+1)*1000/15-5523;
          // Stream copy starts on the next keyframe. Keep the entire event.
          assert.ok(firstMs >= 0 && firstMs < 500 && Math.abs(endMs-70000)<67);
          assert.ok(first>=0 && firstMs<=3000 && endMs>=67942);
          assert.deepEqual(decoded,original.slice(first,last+1));
        }
        assert.equal(await readFile(manifest,"utf8"),raw);
      } finally {
        for(const [k,v] of saved) if(v===undefined)delete process.env[k];else process.env[k]=v;
        await rm(upper,{recursive:true,force:true});
      }
    });
  }
});

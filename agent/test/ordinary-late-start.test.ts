import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CircularClipBuffer } from "../src/clip-buffer.js";
import { CameraTimeline } from "../src/v102/timeline.js";
import { installV103EarlyEvidencePinning } from "../src/v103/early-evidence-pinning.js";
import { enableV104RtspContinuity } from "../src/v104/rtsp-continuity.js";
import { deferOrRemember } from "../src/v102/event-preroll.js";

test("ordinary: delayed first frame and event start are different observations", {
  skip: process.platform!=="linux" || process.env.MONITORIA_TEST_PREROLL_MEDIA!=="1",
},async t=>{
  // Isolated test process. Only capture and legacy assembly are simulated.
  const proto=CameraTimeline.prototype as any;
  proto.captureAt=async (iso:string)=>({capturedAt:iso});
  proto.preserveEventClip=async ()=>{};
  enableV104RtspContinuity();
  installV103EarlyEvidencePinning();
  for (const mode of ["late","disabled","other","no-source","normal","held"]) {
    await t.test(mode,async()=>{
      const upper=await mkdtemp(path.join(tmpdir(),"late-"));
      const cam=randomUUID(), installation=randomUUID(), evt=randomUUID();
      const root=path.join(upper,installation,"state");
      const evidence=path.join(root,"event-video-evidence",cam),live=path.join(root,"clip-buffer",cam);
      const epoch=Date.now()-76000;
      const iso=(n:number)=>new Date(epoch+n).toISOString();
      const env={MONITORIA_CONFIG_DIR:root, MONITORIA_CLOUD_LIVE_HEADROOM:"1",
        MONITORIA_LINUX_PINNED_RETRY:"1",MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID:cam,
        MONITORIA_CLOUD_EVENT_PREROLL:installation+":"+cam};
      const saved=new Map(Object.keys(env).map(k=>[k,process.env[k]]));
      Object.assign(process.env,env);
      try {
        const o={cameraId:cam,cameraName:"synthetic",ffmpegPath:"",rtspUrl:"",captureIntervalSeconds:1,log:()=>{}};
        const tl=new CameraTimeline(o);
        const buf=new CircularClipBuffer(o);
        await mkdir(live,{recursive:true}); await mkdir(evidence,{recursive:true});
        Object.assign(tl,{evidenceRoot:evidence,directory:live,dataRoot:root});
        const sample: Array<{path:string;name:string;modifiedAt:number;startedAt:number;bytes:number}>=[];
        for(let i=0;i<28;i++){
          const name=String(epoch-100000)+"-"+String(200+i).padStart(6,"0")+".ts";
          const file=path.join(live,name);
          await writeFile(file,Buffer.alloc(752,0x47));
          const d=new Date(epoch+(i-2)*3000+1800);
          await utimes(file,d,d);
          const end=(await stat(file)).mtimeMs;
          sample.push({path:file,name,modifiedAt:end,startedAt:end-3000,bytes:752});
        }
        let closed=6;
        Object.assign(tl,{segments:async()=>sample.slice(3,closed)});
        for (const item of sample.slice(0,3)) {
          if(mode!=="no-source") {
            assert.equal(await deferOrRemember(root,{path:item.path,cameraId:cam,
              mtimeMs:item.modifiedAt,bytes:item.bytes}),false);
          }
          await unlink(item.path);
        }
        Object.assign(buf,{timeline:tl});
        await buf.start();
        const offset=mode==="normal"?0:5194;
        await tl.captureAt(iso(3000+offset),{prefix:evt+(offset?"-extra":"-start")});
        if(mode==="other") process.env.MONITORIA_CLOUD_EVENT_PREROLL=installation+":"+randomUUID();
        if(mode==="disabled") process.env.MONITORIA_CLOUD_LIVE_HEADROOM="0";
        if(mode==="held") await writeFile(path.join(evidence,".receipt-hold-v1"),"hold");
        closed=27;
        await tl.preserveEventClip(evt,iso(3000),iso(67942),310);
        const m=JSON.parse(await readFile(path.join(evidence,evt+".pinning","manifest.json"),"utf8"));
        assert.equal(m.startedAt,iso(3000+offset));
        assert.equal(m.endedAt,iso(67942));
        const success=mode==="late"||mode==="normal";
        const head=m.segments[0].startedAt-epoch;
        assert.ok(Math.abs(head-(success?-4200:1800))<1,mode+" head "+head);
        assert.equal(m.segments.length,success?26:24);
        assert.equal(new Set(m.segments.map((s:{name:string})=>s.name)).size,m.segments.length);
      } finally {
        for(const [k,v] of saved) if(v===undefined)delete process.env[k];else process.env[k]=v;
        await rm(upper,{recursive:true,force:true});
      }
    });
  }
});

import test from "node:test";import assert from "node:assert/strict";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";import os from "node:os";import path from "node:path";
import {execFileSync} from "node:child_process";
import {acquireTimeline,releaseTimeline} from "../agent/src/v102/timeline";
import {pdvCaptureMode} from "../agent/src/integrations/capture-mode";
test("exactly one canonical PDV producer is selected by flags",()=>{assert.equal(pdvCaptureMode({}),"off");assert.equal(pdvCaptureMode({MONITORIA_PDV_ACTIVITY_ENABLED:"true"}),"off");assert.equal(pdvCaptureMode({MONITORIA_PDV_TEMPORAL_ENABLED:"true"}),"common_clip");assert.equal(pdvCaptureMode({MONITORIA_PDV_TEMPORAL_ENABLED:"true",MONITORIA_PDV_ACTIVITY_ENABLED:"true"}),"activity");});
test("optional temporal subscriber reuses one decoder and does not accelerate ordinary subscribers",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"pdv-timeline-")),old=process.env.MONITORIA_CONFIG_DIR;process.env.MONITORIA_CONFIG_DIR=root;
 const executable=path.join(root,process.platform==="win32"?"fake-decoder.exe":"fake-decoder"),marker=path.join(root,"launches"),id="00000000-0000-4000-8000-000000000001";
 const decoderSource=process.platform==="win32"?path.join(root,"fake-decoder.cjs"):executable;
 await writeFile(decoderSource,`#!/usr/bin/env node\nrequire('node:fs').appendFileSync(${JSON.stringify(marker)},'launch\\n');let i=0;setInterval(()=>{process.stdout.write(Buffer.alloc(160*90,100));i++;},260);`,{mode:0o700});
 if(process.platform==="win32")execFileSync("bun",["build",decoderSource,"--compile","--outfile",executable],{stdio:"pipe",timeout:60000});
 let first:Awaited<ReturnType<typeof acquireTimeline>>|null=null,second:Awaited<ReturnType<typeof acquireTimeline>>|null=null;
 try{const options={cameraId:id,cameraName:"synthetic",ffmpegPath:executable,rtspUrl:"rtsp://not-contacted.invalid/test",captureIntervalSeconds:1,log:()=>{}};first=await acquireTimeline(options);second=await acquireTimeline(options);assert.equal(first,second);let ordinary=0,temporal=0;
  const done=new Promise<void>((resolve,reject)=>{const deadline=setTimeout(()=>reject(new Error("synthetic decoder deadline")),5000);first!.subscribe(()=>ordinary++);first!.subscribeIntegration(()=>{temporal++;if(temporal>=9){clearTimeout(deadline);resolve();}});});await done;
  assert.equal((await readFile(marker,"utf8")).trim().split("\n").length,1);assert.ok(ordinary>=2&&ordinary<=4);assert.ok(temporal>=ordinary*2);
 }finally{if(second)await releaseTimeline(id,second);if(first)await releaseTimeline(id,first);if(old===undefined)delete process.env.MONITORIA_CONFIG_DIR;else process.env.MONITORIA_CONFIG_DIR=old;await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:200});}
});

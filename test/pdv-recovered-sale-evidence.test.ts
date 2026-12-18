import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {gunzipSync} from "node:zlib";
import {extractRecoveredVideoFrames} from "../src/pdv-legal/recovered-video-frames";
import {selectAdaptiveVideoIndices} from "../src/pdv-legal/adaptive-video-selection";
import {adaptiveVideoSamplingEnabled} from "../src/pdv-legal/adaptive-video-profile";
import {recoveredSequence,type ReadyRecoveryRow} from "../src/pdv-legal/recovered-sale-evidence";
const binary=resolve("runtime-assets/pdv/ffmpeg.gz");
test("real synthetic MP4 recovery preserves frame order, budget, and stable IDs",{skip:!existsSync(binary)},async()=>{
 const root=mkdtempSync(join(tmpdir(),"pdv-decode-test-"));
 try{
  const exe=join(root,"ffmpeg"),input=join(root,"video.mp4");
  writeFileSync(exe,gunzipSync(readFileSync(binary)),{mode:0o700});
  execFileSync(exe,["-nostdin","-loglevel","error","-f","lavfi","-i","testsrc2=size=640x360:rate=12","-t","8","-c:v","libx264","-threads","1",input],{timeout:15000});
  const frames=await extractRecoveredVideoFrames(readFileSync(input),8,8000);
  assert.ok(frames.length>=4&&frames.length<=24);
  assert.ok(frames.every((f,i)=>f.bytes.length>=1024&&f.bytes.length<=81920&&f.bytes[0]===255&&f.bytes[1]===216&&(i===0||f.offsetMs>frames[i-1]!.offsetMs)));
  const row={id:"11111111-1111-4111-8111-111111111111",organization_id:"22222222-2222-4222-8222-222222222222",camera_id:"33333333-3333-4333-8333-333333333333",zone_id:"44444444-4444-4444-8444-444444444444",branch_code:"37766",terminal_id:"8CFE728B0857",requested_start_at:"2026-12-05T13:00:00Z",requested_end_at:"2026-12-05T13:00:08Z"} as ReadyRecoveryRow;
  const a=recoveredSequence(row,frames),b=recoveredSequence(row,frames);
  assert.deepEqual(a,b);assert.equal(a.sessionId,row.id);assert.equal(a.coverage.sessionComplete,false);assert.equal(a.clock.status,"unverified");
  assert.equal(new Set(a.frames.map(f=>f.evidenceId)).size,frames.length);
  assert.throws(()=>recoveredSequence(row,[frames[0]!,frames[0]!]));
 }finally{rmSync(root,{recursive:true,force:true});}
});
test("backend recovery keeps existing authorization, storage quotas, session IDs and ready state",()=>{
 const source=readFileSync("src/pdv-legal/recovered-sale-evidence.ts","utf8");
 assert.match(source,/authorizeTemporalIngestion\(db,sequence\)/);
 assert.match(source,/storage.reserveUpload\(s,bytes,manifest\)/);
 assert.match(source,/storage.registerSequence\(s,manifest\)/);
 assert.match(source,/\.eq\("status","ready"\)\.eq\("content_sha256",row.content_sha256\)/);
 assert.doesNotMatch(source,/analyzePdvTemporalSequence\(/);
 assert.match(readFileSync("src/pdv-legal/sale-clip-reconciliation.ts","utf8"),/completeRecoveredPdvEvidence\(admin,row as ReadyRecoveryRow\)/);
});

test("recovered local sale preserves version 2 identity, timing and partial coverage",()=>{
 const row={id:"11111111-1111-4111-8111-111111111111",organization_id:"22222222-2222-4222-8222-222222222222",camera_id:"33333333-3333-4333-8333-333333333333",zone_id:"44444444-4444-4444-8444-444444444444",local_module_id:"55555555-5555-4555-8555-555555555555",sale_id:"16082",branch_code:"1",terminal_id:"2",requested_start_at:"2026-12-09T13:00:00Z",requested_end_at:"2026-12-09T13:00:08Z"} as ReadyRecoveryRow;
 const seq=recoveredSequence(row,[{offsetMs:1000,bytes:Buffer.from("frame-one")},{offsetMs:2000,bytes:Buffer.from("frame-two")}]);
 assert.equal(seq.version,2);assert.deepEqual(seq.localReceipt,{provider:"syndata",moduleId:row.local_module_id,saleId:"16082"});
 assert.equal(seq.terminalId,"2");assert.equal(seq.coverage.sessionComplete,false);
 assert.throws(()=>recoveredSequence({...row,sale_id:undefined},[{offsetMs:1000,bytes:Buffer.from("frame-one")},{offsetMs:2000,bytes:Buffer.from("frame-two")}]));
});

test("adaptive sampling reserves anchors and real neighboring frames around a brief localized movement",()=>{
 const frames=Array.from({length:120},(_,i)=>({offsetMs:(i+1)*250,pixels:Uint8Array.from({length:100},(_,p)=>i===51&&p<25?200:20)}));
 const indices=selectAdaptiveVideoIndices(frames,24);
 assert.equal(indices.length,24);assert.equal(indices[0],0);assert.equal(indices.at(-1),119);
 assert.ok(indices.includes(51)&&indices.includes(52));
 assert.deepEqual(indices,[...new Set(indices)].sort((a,b)=>a-b));
 assert.deepEqual(selectAdaptiveVideoIndices(frames,24),indices);
 assert.throws(()=>selectAdaptiveVideoIndices(frames,65));
 assert.throws(()=>selectAdaptiveVideoIndices([frames[1]!,frames[0]!],24));
});
test("adaptive profile is a separate scoped future-only opt-in",()=>{
 const scope={organizationId:"org",cameraId:"camera",sessionId:"clip",zoneId:"zone",branchId:"1",terminalId:"2",localReceipt:{provider:"syndata" as const,moduleId:"module",saleId:"42"},startedAt:"2026-12-10T13:40:00Z",endedAt:"2026-12-10T13:41:00Z"};
 const base={pdvCountingProfile:{mode:"continuous_passage_v1",enabled:true,cameraId:"camera",moduleId:"module",effectiveFrom:"2026-12-09T00:00:00Z"}};
 const settings={...base,pdvAdaptiveVideoSampling:{version:1,enabled:true,cameraId:"camera",moduleId:"module",effectiveFrom:"2026-12-10T13:35:00Z"}};
 assert.equal(adaptiveVideoSamplingEnabled(base,scope),false);
 assert.equal(adaptiveVideoSamplingEnabled(settings,scope),true);
 assert.equal(adaptiveVideoSamplingEnabled(settings,{...scope,localReceipt:undefined}),false);
 assert.equal(adaptiveVideoSamplingEnabled(settings,{...scope,cameraId:"other"}),false);
 assert.equal(adaptiveVideoSamplingEnabled(settings,{...scope,startedAt:"2026-12-10T13:30:00Z"}),false);
});
test("adaptive decoder selects only real ordered MP4 timestamps and preserves storage budget",{skip:!existsSync(binary)},async()=>{
 const root=mkdtempSync(join(tmpdir(),"pdv-adaptive-test-"));
 try{
  const exe=join(root,"ffmpeg"),input=join(root,"video.mp4");
  writeFileSync(exe,gunzipSync(readFileSync(binary)),{mode:0o700});
  execFileSync(exe,["-nostdin","-loglevel","error","-f","lavfi","-i","testsrc2=size=640x360:rate=12","-t","12","-c:v","libx264","-threads","1",input],{timeout:15000});
  const bytes=readFileSync(input);
  const bounds={left:.1,top:.2,right:.6,bottom:.8};
  const frames=await extractRecoveredVideoFrames(bytes,12,12000,64,bounds);
  const again=await extractRecoveredVideoFrames(bytes,12,12000,64,bounds);
  assert.ok(frames.length>=4&&frames.length<=64);
  assert.ok(frames.every((f,i)=>f.offsetMs>0&&f.offsetMs<=12000&&(i===0||f.offsetMs>frames[i-1]!.offsetMs)));
  assert.ok(frames.reduce((n,f)=>n+f.bytes.length,0)<=2500*1024);
  assert.deepEqual(again,frames);
  const legacy=await extractRecoveredVideoFrames(bytes,12,12000,24);
  assert.ok(legacy.length<=24);
  assert.ok(frames[0]!.offsetMs<=400,"the scoring pass must actually use the 250ms cadence");
 }finally{rmSync(root,{recursive:true,force:true});}
});
test("new MP4 path never acknowledges unregistered visual evidence or overwrites a prior reservation",()=>{
 const route=readFileSync("app/api/agent/pdv/sequences/route.ts","utf8");
 assert.ok(route.indexOf("await authorizeTemporalIngestion(admin,parsed.sequence)")<route.indexOf("await loadAdaptiveVideoBounds(admin,parsed.sequence)"));
 assert.match(route,/!prior.error&&!prior.data&&!reservation.error&&!reservation.data/);
 assert.match(route,/return reply\(\{ok:false,error:"server_sampling_required"\},409\)/);
 const recovery=readFileSync("src/pdv-legal/recovered-sale-evidence.ts","utf8");
 assert.ok(recovery.indexOf("verified.contentSha256!==row.content_sha256")<recovery.indexOf("await loadAdaptiveVideoBounds"));
});

test("180 second adaptive sampling retains a bounded temporal gap under clustered motion",()=>{
 const frames=Array.from({length:720},(_,i)=>({offsetMs:(i+1)*250,pixels:Uint8Array.from({length:100},(_,p)=>i<180&&i%2===0&&p<30?220:20)}));
 const indices=selectAdaptiveVideoIndices(frames,64);
 const gaps=indices.slice(1).map((j,i)=>frames[j]!.offsetMs-frames[indices[i]!]!.offsetMs);
 assert.equal(indices.length,64);assert.equal(indices[0],0);assert.equal(indices.at(-1),719);
 assert.ok(Math.max(...gaps)<=3500, "regular 250ms candidates must not produce 5-second holes");
});
test("local recovery has a dedicated authenticated cron and skips undersized fragments instead of blocking later work",()=>{
 const src=readFileSync("src/pdv-legal/local-clip-evidence-recovery.ts","utf8");
 assert.match(src,/duration<1000\|\|duration>180000\)continue/);
 assert.match(src,/order\("ready_at",\{ascending:true\}\)/);
 assert.match(src,/attempted>=3/);
 assert.match(src,/await completeRecoveredPdvEvidence\(db,clip,\{localProvider:grant.provider\}\)/);
 const config=JSON.parse(readFileSync("vercel.json","utf8"));
 assert.equal(config.crons.filter((x:{path:string})=>x.path==="/api/cron/pdv-local-evidence").length,1);
 const route=readFileSync("app/api/cron/pdv-local-evidence/route.ts","utf8");
 assert.ok(route.indexOf("timingSafeEqual(left,right)")<route.indexOf("await recoverLocalPdvEvidence()"));
 assert.doesNotMatch(readFileSync("app/api/cron/pdv-monitoring/route.ts","utf8"),/await recoverLocalPdvEvidence/);
});

test("calibrated hint candidates can spend spare frames without removing anchors or increasing budget",()=>{
 const frames=Array.from({length:720},(_,i)=>({offsetMs:(i+1)*250,pixels:new Uint8Array(100)}));
 const indices=selectAdaptiveVideoIndices(frames,64,[12500,50000,81500,101250]);
 assert.equal(indices.length,64);assert.equal(indices[0],0);assert.equal(indices.at(-1),719);
 assert.ok(indices.some(i=>Math.abs(frames[i]!.offsetMs-12500)<=750));
 assert.ok(Math.max(...indices.slice(1).map((j,i)=>frames[j]!.offsetMs-frames[indices[i]!]!.offsetMs))<=3500);
});

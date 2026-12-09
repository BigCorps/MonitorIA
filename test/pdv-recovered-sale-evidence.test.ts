import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync,mkdtempSync,rmSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {gunzipSync} from "node:zlib";
import {extractRecoveredVideoFrames} from "../src/pdv-legal/recovered-video-frames";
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

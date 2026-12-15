import test from "node:test";
import assert from "node:assert/strict";
import {inspectPdvUploadedVideo} from "../src/pdv-legal/uploaded-video-integrity";
import {readFileSync} from "node:fs";
const word=(...values:number[])=>{const b=Buffer.alloc(values.length*4);values.forEach((v,i)=>b.writeUInt32BE(v,i*4));return b;};
const box=(type:string,...parts:Buffer[])=>{const b=Buffer.concat(parts);return Buffer.concat([word(b.length+8),Buffer.from(type),b]);};
function fixture({duration=90,offset=0,sampleBytes=12000,codec="avc1",timedSamples=2}={}){
 const ftyp=box("ftyp",Buffer.from("isom"),word(0)),payload=Buffer.alloc(24000,3);
 const mdat=box("mdat",payload);
 const timing=word(0,0,0,1000,duration*1000);
 const stbl=box("stbl",box("stsd",word(0,1,16),Buffer.from(codec),word(0,0)),
  box("stsz",word(0,sampleBytes,2)),box("stts",word(0,1,timedSamples,duration*500)),
  box("stco",word(0,1,ftyp.length+8+offset)),box("stsc",word(0,1,1,2,1)));
 return Buffer.concat([ftyp,mdat,box("moov",box("mvhd",timing),box("trak",box("mdia",box("mdhd",timing),box("hdlr",word(0,0),Buffer.from("vide")),box("minf",stbl))))]);
}
test("independently validates uploaded MP4 length, video samples, timing and hash",()=>{
 const file=fixture();const verified=inspectPdvUploadedVideo(file,90);
 assert.equal(verified?.actualDurationSeconds,90);assert.equal(verified?.byteSize,file.length);assert.match(verified?.contentSha256??"",/^[a-f0-9]{64}$/);
});
test("rejects incomplete, wrong duration or out-of-media sample data",()=>{
 for(const bad of [fixture({duration:70}),fixture({duration:120}),fixture({offset:1}),fixture({sampleBytes:12001}),fixture({codec:"mp4a"}),fixture({timedSamples:1}),fixture().subarray(0,-1)])assert.equal(inspectPdvUploadedVideo(bad,90),null);
});
test("recovery is scoped, uses actual bytes and does not require a thumbnail or fabricate analysis",()=>{
 const recovery=readFileSync("src/pdv-legal/uploaded-clip-recovery.ts","utf8");
 assert.match(recovery,/inspectPdvUploadedVideo\(data,expected\)/);
 assert.match(recovery,/preview_byte_size:null,preview_sha256:null/);
 assert.match(recovery,/\.eq\("attempts",row.attempts\)\.eq\("updated_at",row.updated_at\)/);
 assert.match(recovery,/row.status==="claimed"&&Date.parse\(row.lease_expires_at/);
 const cron=readFileSync("src/pdv-legal/sale-clip-reconciliation.ts","utf8");
 assert.match(cron,/b.agentId===row.agent_id&&b.cameraId===row.camera_id&&b.zoneId===row.zone_id/);
 assert.match(cron,/recoverPdvUploadedClip\(admin,row as UploadedClipRow\)/);
});

test("Linux recovery is opt-in and thumbnail-only recovery cannot admit an AI session",()=>{
 const cron=readFileSync("src/pdv-legal/sale-clip-reconciliation.ts","utf8");
 assert.match(cron,/platform==="linux"/);
 assert.match(cron,/from\("pdv_local_inference_workers"\)/);
 assert.match(cron,/w.agent_id===b.agentId&&w.camera_id===b.cameraId/);
 assert.match(cron,/completeRecoveredPdvEvidence\(admin,row as ReadyRecoveryRow,\{previewOnly:true\}\)/);
 const evidence=readFileSync("src/pdv-legal/recovered-sale-evidence.ts","utf8");
 assert.ok(evidence.indexOf("if(previewOnly)return false;")<evidence.indexOf("const admission=await admitTemporalSubmission"));
 const completion=readFileSync("app/api/agent/pdv/sale-clips/[requestId]/complete/route.ts","utf8");
 assert.match(completion,/agent.platform==="linux"&&!row.local_module_id/);
 assert.match(completion,/recoverPdvUploadedClip\(admin,row as UploadedClipRow,v.claimToken\)/);
});

test("authorized Windows and enrolled Linux fiscal polls prepare upload URLs before claim consumption",()=>{
 const route=readFileSync("app/api/agent/pdv/sale-clips/pending/route.ts","utf8");
 const preflight=route.indexOf("const preflight=localWindows||isCloud(item);");
 const prepare=route.indexOf("const prepared=preflight?await prepareUpload():null;");
 const failure=route.indexOf("if(prepared&&(prepared[0].error");
 const claim=route.indexOf("const claimToken=randomUUID()",prepare);
 assert.ok(preflight>=0&&preflight<prepare&&prepare<failure&&failure<claim);
 assert.match(route,/if\(preflight&&Date\.now\(\)-pollStartedAt>=11000\)return response/);
 assert.match(route,/\.eq\("id",item\.id\)\.eq\("status",item\.status\)\.eq\("attempts",item\.attempts\)/);
});

test("eligible Windows and Linux fiscal polls defer expired claim maintenance without relaxing authorization",()=>{
 const route=readFileSync("app/api/agent/pdv/sale-clips/pending/route.ts","utf8");
 assert.match(route,/const deferMaintenance=!!cloudCamera\|\|\(agent\.platform==="win32"&&local\.length>0\)/);
 assert.match(route,/if\(pdvAndroid\)after\(maintainClaims\);\s*else if\(deferMaintenance\)after/);
 assert.match(route,/else if\(!await maintainClaims\(\)\)return unavailable\(\)/);
 assert.match(route,/if\(!isAuthorized\(item\)\)continue/);
 assert.match(route,/\.eq\("status","claimed"\)\.lt\("lease_expires_at",nowIso\)/);
});

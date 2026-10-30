import test from "node:test";import assert from "node:assert/strict";
import {uploadPdvSequence,type SequenceUploadInput,type SequenceUploadDependencies} from "../agent/src/integrations/sequence-upload";
const id="00000000-0000-4000-8000-000000000001",frame2="00000000-0000-4000-8000-000000000002",time=Date.parse("2026-10-28T12:00:00Z");
const scope={organizationId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"8CFE728B0857"};
const input:SequenceUploadInput={enabled:true,authenticatedAssignment:{contractVersion:1,integrationId:id,...scope,enabled:true,validFrom:new Date(time-1000).toISOString(),expiresAt:new Date(time+60000).toISOString(),capabilities:["pdv_temporal_v1"],consentReference:"ref",maxGapMs:500},expected:scope,sessionId:id,startedAt:new Date(time).toISOString(),endedAt:new Date(time+500).toISOString(),filePath:"/private/clip.mp4",apiBaseUrl:"https://monitoria.cam",agentToken:"private-key"};
const jpeg=Buffer.from([255,216,255,217]).toString("base64");
function deps(){let body="",calls=0;const d:SequenceUploadDependencies={nowMs:()=>time,sample:async()=>({mediaSha256:"a".repeat(64),byteSize:8,maximumGapMs:250,sourceMaximumGapMs:0,coverageClaim:"sampled_not_complete",frames:[{evidenceId:id,sequence:0,offsetMs:0,imageBase64:jpeg,byteSize:4},{evidenceId:frame2,sequence:1,offsetMs:250,imageBase64:jpeg,byteSize:4}]}),send:async<T>(_base:string,_token:string,path:string,init:RequestInit={})=>{calls++;assert.equal(path,"/api/agent/pdv/sequences");body=String(init?.body);return {ok:true} as T;}};return {d,get body(){return body;},get calls(){return calls;}};}
test("uploads stable private sequence via authenticated API without paths/secrets",async()=>{const c=deps();assert.equal((await uploadPdvSequence(input,c.d)).status,"submitted");const a=c.body;assert.equal((await uploadPdvSequence(input,c.d)).status,"submitted");assert.equal(a,c.body);assert.doesNotMatch(a,/private|apiBaseUrl|filePath|agentToken/);assert.equal(JSON.parse(a).sequence.clock.status,"unverified");assert.equal(JSON.parse(a).sequence.coverage.sessionComplete,false);});
test("OFF, foreign assignment and gap do not send",async()=>{const c=deps();assert.equal((await uploadPdvSequence({...input,enabled:false},c.d)).status,"off");assert.equal((await uploadPdvSequence({...input,expected:{...scope,cameraId:frame2}},c.d)).status,"denied");assert.equal((await uploadPdvSequence({...input,endedAt:new Date(time+5000).toISOString()},c.d)).status,"inconclusive");assert.equal(c.calls,0);});

test("measured source cadence may authorize sparse sampling without hiding its coverage gap",async()=>{
 const c=deps(),original=c.d.sample!;
 const sparse:SequenceUploadDependencies={...c.d,sample:async(...args)=>({...await original(...args),sourceMaximumGapMs:250})};
 const result=await uploadPdvSequence({...input,endedAt:new Date(time+5000).toISOString()},sparse);
 assert.equal(result.status,"submitted");
 const parsed=JSON.parse(c.body);assert.equal(parsed.sequence.coverage.maximumGapMs,4750);assert.equal(parsed.sequence.coverage.sessionComplete,false);
});
test("capability expiring during sampling is retryable rather than a terminal video gap",async()=>{
 const c=deps(),sample=c.d.sample!;let now=time;
 const result=await uploadPdvSequence(input,{...c.d,nowMs:()=>now,sample:async(...args)=>{const s=await sample(...args);now=time+60000;return s;}});
 assert.equal(result.status,"denied");assert.equal(c.calls,0);
});

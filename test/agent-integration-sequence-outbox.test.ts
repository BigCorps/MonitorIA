import test from "node:test";import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,access} from "node:fs/promises";import path from "node:path";import os from "node:os";import {createHash} from "node:crypto";
import {PdvSequenceOutbox} from "../agent/src/integrations/sequence-outbox";
const id="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002",start=Date.parse("2026-10-28T12:00:00Z");
const expected={organizationId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"8CFE728B0857"};
const assignment=(now:number)=>({contractVersion:1,integrationId:id,...expected,enabled:true,validFrom:new Date(now-1000).toISOString(),expiresAt:new Date(now+300000).toISOString(),capabilities:["pdv_temporal_v1"],consentReference:"ref",maxGapMs:500});
async function fixture(){const root=await mkdtemp(path.join(os.tmpdir(),"pdv-outbox-")),media=path.join(root,"original.mp4"),bytes=Buffer.from("test clip bytes");await writeFile(media,bytes);return {root,media,directory:path.join(root,"private"),bytes,sha256:createHash("sha256").update(bytes).digest("hex")};}
test("outbox survives restart and source deletion, reauthorizes, persists backoff and stable session",async()=>{
 const f=await fixture();let now=start,calls=0;const input={enabled:true,authenticatedAssignment:assignment(now),expected,sessionId:id,startedAt:new Date(start).toISOString(),endedAt:new Date(start+1000).toISOString(),filePath:f.media,sha256:f.sha256};
 const context=()=>({enabled:true,apiBaseUrl:"https://monitoria.cam",agentToken:"secret-never-persisted",assignmentFor:()=>assignment(now)});
 try{
  const first=new PdvSequenceOutbox(f.directory,{now:()=>now});assert.equal((await first.enqueue(input)).status,"queued");await rm(f.media);
  const metadata=await readFile(path.join(f.directory,id,"item.json"),"utf8");assert.doesNotMatch(metadata,/secret|filePath|apiBaseUrl|authenticatedAssignment|original/);
  const retry=new PdvSequenceOutbox(f.directory,{now:()=>now,upload:async request=>{calls++;assert.equal(request.sessionId,id);assert.deepEqual(await readFile(request.filePath),f.bytes);return {status:"unavailable"};}});
  assert.equal((await retry.drain(context())).status,"unavailable");assert.equal(calls,1);
  const restarted=new PdvSequenceOutbox(f.directory,{now:()=>now,upload:async()=>{calls++;return {status:"submitted"};}});
  assert.equal((await restarted.drain(context())).status,"idle");assert.equal(calls,1);
  now+=30000;assert.equal((await restarted.drain({...context(),assignmentFor:()=>null})).status,"denied");assert.equal(calls,1);
  now+=30000;assert.equal((await restarted.drain(context())).status,"submitted");assert.equal(calls,2);assert.deepEqual(await readdir(f.directory),[]);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test("outbox OFF has no disk effects; scope, changed bytes and expiry cannot upload",async()=>{
 const f=await fixture();let now=start,calls=0;const queue=new PdvSequenceOutbox(f.directory,{now:()=>now,upload:async()=>{calls++;return {status:"submitted"};}});
 const input={enabled:true,authenticatedAssignment:assignment(now),expected,sessionId:id,startedAt:new Date(start).toISOString(),endedAt:new Date(start+1000).toISOString(),filePath:f.media,sha256:f.sha256};
 try{
  assert.equal((await queue.enqueue({...input,enabled:false})).status,"off");await assert.rejects(access(f.directory));
  assert.equal((await queue.enqueue({...input,expected:{...expected,cameraId:other}})).status,"denied");
  assert.equal((await queue.enqueue(input)).status,"queued");await writeFile(path.join(f.directory,id,"clip.mp4"),"tampered bytes!");
  assert.equal((await queue.drain({enabled:true,apiBaseUrl:"https://monitoria.cam",agentToken:"secret",assignmentFor:()=>assignment(now)})).status,"invalid");assert.equal(calls,0);
  assert.equal((await queue.enqueue(input)).status,"queued");now+=86400001;
  assert.equal((await queue.drain({enabled:true,apiBaseUrl:"https://monitoria.cam",agentToken:"secret",assignmentFor:()=>assignment(now)})).status,"idle");assert.equal(calls,0);assert.deepEqual(await readdir(f.directory),[]);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test("concurrent duplicate enqueue is immutable",async()=>{
 const f=await fixture();const queue=new PdvSequenceOutbox(f.directory,{now:()=>start});
 const input={enabled:true,authenticatedAssignment:assignment(start),expected,sessionId:id,startedAt:new Date(start).toISOString(),endedAt:new Date(start+1000).toISOString(),filePath:f.media,sha256:f.sha256};
 try{const results=await Promise.all([queue.enqueue(input),queue.enqueue(input)]);assert.deepEqual(results.map(r=>r.status),["queued","queued"]);assert.equal((await queue.enqueue({...input,sha256:"f".repeat(64)})).status,"conflict");assert.deepEqual(await readdir(f.directory),[id]);}
 finally{await rm(f.root,{recursive:true,force:true});}
});
test("queue admission caps pending items before copying new media",async()=>{
 const f=await fixture(),queue=new PdvSequenceOutbox(f.directory,{now:()=>start});
 const input={enabled:true,authenticatedAssignment:assignment(start),expected,sessionId:id,startedAt:new Date(start).toISOString(),endedAt:new Date(start+1000).toISOString(),filePath:f.media,sha256:f.sha256};
 try{
  for(let i=1;i<=50;i++)assert.equal((await queue.enqueue({...input,sessionId:`00000000-0000-4000-8000-${i.toString().padStart(12,"0")}`})).status,"queued");
  assert.equal((await queue.enqueue({...input,sessionId:"00000000-0000-4000-8000-999999999999"})).status,"limited");assert.equal((await readdir(f.directory)).length,50);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test("failed copy is cleaned, crashed staging is recovered and stale assignment never sends",async()=>{
 const f=await fixture();let now=start,calls=0;const queue=new PdvSequenceOutbox(f.directory,{now:()=>now,upload:async()=>{calls++;return {status:"submitted"};}});
 const input={enabled:true,authenticatedAssignment:assignment(start),expected,sessionId:id,startedAt:new Date(start).toISOString(),endedAt:new Date(start+1000).toISOString(),filePath:f.media,sha256:f.sha256};
 try{
  await assert.rejects(queue.enqueue({...input,sha256:"a".repeat(64)}));assert.deepEqual(await readdir(f.directory),[]);
  const abandoned=path.join(f.directory,`.pending-${id}`);await mkdir(abandoned);await writeFile(path.join(abandoned,"clip.mp4"),"partial");
  assert.equal((await queue.enqueue(input)).status,"queued");assert.deepEqual(await readdir(f.directory),[id]);
  now+=300001;assert.equal((await queue.drain({enabled:true,apiBaseUrl:"https://monitoria.cam",agentToken:"secret",assignmentFor:()=>assignment(start)})).status,"denied");assert.equal(calls,0);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test("authorization lost during sampling retains durable clip for fresh capability retry",async()=>{
 const f=await fixture();let now=start,calls=0;
 const queue=new PdvSequenceOutbox(f.directory,{now:()=>now,upload:async()=>{calls++;return calls===1?{status:"denied"}:{status:"submitted"};}});
 try{await queue.enqueue({enabled:true,authenticatedAssignment:assignment(now),expected,sessionId:id,startedAt:new Date(start).toISOString(),endedAt:new Date(start+1000).toISOString(),filePath:f.media,sha256:f.sha256});
  const context=()=>({enabled:true,apiBaseUrl:"https://monitoria.cam",agentToken:"secret",assignmentFor:()=>assignment(now)});
  assert.equal((await queue.drain(context())).status,"denied");await access(path.join(f.directory,id,"clip.mp4"));
  now+=30000;assert.equal((await queue.drain(context())).status,"submitted");assert.equal(calls,2);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test("multi-zone replay asks for its own terminal and fails closed if the other terminal is returned",async()=>{
 const f=await fixture();let now=start,uploads=0;
 const secondScope={...expected,zoneId:other,terminalId:"FC77706E2048"};
 const secondAssignment={...assignment(now),...secondScope};
 const input={enabled:true,authenticatedAssignment:secondAssignment,expected:secondScope,
  sessionId:other,startedAt:new Date(start).toISOString(),endedAt:new Date(start+1000).toISOString(),filePath:f.media,sha256:f.sha256};
 const queue=new PdvSequenceOutbox(f.directory,{now:()=>now,upload:async request=>{
  uploads++;assert.equal(request.expected.zoneId,other);assert.equal(request.expected.terminalId,"FC77706E2048");
  assert.equal((request.authenticatedAssignment as any)?.terminalId,"FC77706E2048");
  return {status:"submitted"};
 }});
 try{
  assert.equal((await queue.enqueue(input)).status,"queued");
  const context=(wrong:boolean)=>({enabled:true,apiBaseUrl:"https://monitoria.cam",agentToken:"secret",
   assignmentFor:(cameraId:string,scope:typeof secondScope)=>{
    assert.equal(cameraId,id);assert.equal(scope.zoneId,other);assert.equal(scope.terminalId,"FC77706E2048");
    return wrong?assignment(now):secondAssignment;
   }});
  assert.equal((await queue.drain(context(true))).status,"denied");
  assert.equal(uploads,0,"wrong-zone assignment cannot authorize transmission");
  now+=30000;
  assert.equal((await queue.drain(context(false))).status,"submitted");
  assert.equal(uploads,1);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

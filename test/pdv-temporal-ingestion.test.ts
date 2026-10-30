import test from "node:test";import assert from "node:assert/strict";
import {parseTemporalSubmission,authorizeTemporalIngestion,storeTemporalSubmission} from "../src/pdv-legal/temporal-ingestion";
const id="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002",frame2="00000000-0000-4000-8000-000000000003";
const jpeg=Buffer.from([255,216,255,1,255,217]);
const sequence={version:1,organizationId:id,cameraId:id,sessionId:id,zoneId:id,branchId:"37766",terminalId:"8CFE728B0857",startedAt:"2026-10-28T12:00:00Z",endedAt:"2026-10-28T12:00:01Z",clock:{status:"measured",offsetSeconds:12,uncertaintyMs:1},coverage:{sessionComplete:false,maximumGapMs:1000},frames:[{evidenceId:id,sequence:0,offsetMs:0},{evidenceId:frame2,sequence:1,offsetMs:1000}]};
const payload={sequence,images:[id,frame2].map(evidenceId=>({evidenceId,imageBase64:jpeg.toString("base64"),byteSize:jpeg.length}))};
test("ingestion binds immutable bytes and never approves Agent clock",()=>{
 const value=parseTemporalSubmission(payload,id,id);assert.equal(value.sequence.clock.status,"unverified");assert.equal(value.sequence.clock.uncertaintyMs,null);assert.match(value.images[0]!.storagePath,new RegExp(`^${id}/${id}/${id}/[a-f0-9]{64}.jpg$`));
 assert.throws(()=>parseTemporalSubmission(payload,other,id),/scope/);
 assert.throws(()=>parseTemporalSubmission({...payload,images:[payload.images[0],payload.images[0]]},id,id),/images/);
 assert.throws(()=>parseTemporalSubmission({...payload,images:payload.images.map(x=>({...x,byteSize:100}))},id,id),/images/);
});
test("OFF integration authorization never queries privileged sources",async()=>{
 const admin={from:()=>{throw new Error("must not query");}};
 assert.equal(await authorizeTemporalIngestion(admin as never,parseTemporalSubmission(payload,id,id).sequence,{}),false);
});
test("private writes precede durable registration and existing bytes are checked",async()=>{
 const calls:string[]=[];
 const admin={storage:{from:(bucket:string)=>({upload:async(path:string,_bytes:Buffer,options:{upsert:boolean})=>{calls.push(bucket);assert.equal(options.upsert,false);return {error:null};}})}};
 const p=parseTemporalSubmission(payload,id,id);
 assert.equal(await storeTemporalSubmission(admin as never,p,async(s,rows)=>{assert.equal(calls.length,2);assert.equal(s.organizationId,id);assert.equal(rows.length,2);return true;}),true);
 const wrong={storage:{from:()=>({upload:async()=>({error:true}),download:async()=>({error:null,data:new Blob([Buffer.from("bad")])})})}};
 await assert.rejects(()=>storeTemporalSubmission(wrong as never,p,async()=>true),/storage_unavailable/);
});

test("durable quota is checked before any storage write",async()=>{
 const {admitTemporalSubmission}=await import("../src/pdv-legal/temporal-ingestion");
 const parsed=parseTemporalSubmission(payload,id,id);let uploads=0,admissions=0;
 const denied=await admitTemporalSubmission(parsed,async(s,bytes,frames)=>{admissions++;assert.equal(s.sessionId,id);assert.equal(bytes,jpeg.length*2);assert.equal(frames.length,2);assert.match(frames[0]!.sha256,/^[a-f0-9]{64}$/);assert.equal("bytes" in frames[0]!,false);return false;},async()=>{uploads++;return true;});
 assert.deepEqual(denied,{status:"limited"});assert.equal(admissions,1);assert.equal(uploads,0);
 assert.deepEqual(await admitTemporalSubmission(parsed,async()=>true,async()=>{uploads++;return true;}),{status:"registered"});assert.equal(uploads,1);
});

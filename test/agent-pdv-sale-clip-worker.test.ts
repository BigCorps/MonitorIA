import test from "node:test";
import assert from "node:assert/strict";
import {validPdvSaleClipRequest,pollAndProcessPdvSaleClip,type PdvSaleClipWorkerDependencies} from "../agent/src/integrations/sale-clip-worker";
const id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",camera="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",zone="cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const job={
  requestId:id,claimToken:id,cameraId:camera,zoneId:zone,branchCode:"37766",
  terminalId:"8CFE728B0857",partIndex:0,partCount:1,
  clipStartsAt:"2026-11-11T18:47:50.000Z",
  clipEndsAt:"2026-11-11T18:48:55.000Z",durationSeconds:65,
  signedUrl:"https://storage.example.com/video",
  previewSignedUrl:"https://storage.example.com/image",
};
test("clip order rejects a remote URL, invalid duration and out-of-bound parts",()=>{
 assert.equal(validPdvSaleClipRequest({...job,signedUrl:"http://example.com"}),false);
 assert.equal(validPdvSaleClipRequest({...job,durationSeconds:80}),false);
 assert.equal(validPdvSaleClipRequest({...job,partIndex:2}),false);
 assert.equal(validPdvSaleClipRequest(job),true);
});
test("receipt-led video retains its exact UUID through recording, preview, AI and completion",async()=>{
 let messages:string[]=[],cameraRequested="",grantRequested="";
 const deps={
  request:async<T>(_base:string,_token:string,path:string,init?:RequestInit)=>{
   messages.push(path);
   if(path.endsWith("/pending"))return {ok:true,request:job} as T;
   const body=JSON.parse(String(init?.body));
   assert.equal(body.claimToken,id);assert.equal(body.visualSubmitted,true);
   assert.equal(body.status,"ready");assert.equal(body.previewByteSize,10000);
   return {ok:true,status:"ready"} as T;
  },
  source:(cameraId:string)=>{cameraRequested=cameraId;return {buildIntegrationClip:async(req:{requestId:string;clipStartsAt:string;clipEndsAt:string})=>{
   assert.equal(req.requestId,id);assert.equal(req.clipStartsAt,job.clipStartsAt);
   return {path:"/some/safe-location.mp4"};
  }};},
  upload:async()=>({byteSize:17000,contentSha256:"a".repeat(64)}),
  probe:async()=>({durationSeconds:65}),
  preview:async()=>({byteSize:10000,sha256:"b".repeat(64)}),
  submitTemporal:async(input:{sessionId:string;expected:{zoneId:string;terminalId:string}})=>{
   assert.equal(input.sessionId,id);assert.equal(input.expected.zoneId,zone);
   assert.equal(input.expected.terminalId,job.terminalId);
   return {status:"submitted" as const};
  },
 } as unknown as PdvSaleClipWorkerDependencies;
 const result=await pollAndProcessPdvSaleClip({
  enabled:true,apiBaseUrl:"https://monitoria.cam",agentToken:"secret",
  authorizedCamera:()=>true,captureGrant:request=>{
   grantRequested=request.zoneId;
   return {authenticatedAssignment:{},expected:{
    organizationId:id,cameraId:camera,branchId:"37766",terminalId:job.terminalId,zoneId:zone,
   }};
  },
 },deps);
 assert.equal(result.status,"ready");assert.equal(cameraRequested,camera);
 assert.equal(grantRequested,zone);
 assert.equal(messages.length,2);
});
test("missing camera never uploads video and reports failed receipt attempt",async()=>{
 let uploads=0;
 const deps={
  request:async<T>(_base:string,_token:string,path:string,init?:RequestInit)=>{
   if(path.endsWith("/pending"))return {ok:true,request:job} as T;
   assert.equal(JSON.parse(String(init?.body)).status,"failed");return {ok:true} as T;
  },
  source:()=>null,upload:async()=>{uploads++;return {byteSize:17000,contentSha256:"a".repeat(64)};},
  probe:async()=>({durationSeconds:65}),preview:async()=>({byteSize:10000,sha256:"b".repeat(64)}),
  submitTemporal:async()=>({status:"unavailable" as const}),
 } as unknown as PdvSaleClipWorkerDependencies;
 const result=await pollAndProcessPdvSaleClip({enabled:true,apiBaseUrl:"https://monitoria.cam",
  agentToken:"secret",authorizedCamera:()=>false,captureGrant:()=>null},deps);
 assert.equal(result.status,"failed");assert.equal(uploads,0);
});

test("unconfirmed receipt retries only the exact completion and keeps the cached video",async()=>{
 let uploads=0,builds=0,visual=0,stores=0,removals=0,completions=0;
 const sent:unknown[]=[];
 const deps={
  request:async<T>(_base:string,_token:string,requestPath:string,init?:RequestInit)=>{
   if(requestPath.endsWith("/pending"))return {ok:true,request:job} as T;
   const body=JSON.parse(String(init?.body));sent.push(body);completions++;
   if(completions<=2)throw Error("connection lost");
   return {ok:true,duplicate:true} as T;
  },
  source:()=>({buildIntegrationClip:async()=>{builds++;return {path:"/some/safe-location.mp4"};}}),
  upload:async()=>{uploads++;return {byteSize:17000,contentSha256:"a".repeat(64)};},
  probe:async()=>({durationSeconds:65}),
  preview:async()=>({byteSize:10000,sha256:"b".repeat(64)}),
  submitTemporal:async()=>{visual++;return {status:"submitted" as const};},
  cache:{load:async()=>stores?{path:"/some/cached.mp4",release:()=>undefined}:null,
   store:async()=>{stores++;},remove:async()=>{removals++;}}
 } as unknown as PdvSaleClipWorkerDependencies;
 const input={enabled:true,apiBaseUrl:"https://monitoria.cam",agentToken:"secret",authorizedCamera:()=>true,
  captureGrant:()=>({authenticatedAssignment:{},expected:{organizationId:id,cameraId:camera,branchId:"37766",terminalId:job.terminalId,zoneId:zone}})};
 assert.equal((await pollAndProcessPdvSaleClip(input,deps)).status,"unconfirmed");
 assert.equal(builds,1);assert.equal(uploads,1);assert.equal(visual,1);assert.equal(removals,0);assert.equal(stores,1);
 assert.equal(completions,2);assert.deepEqual(sent[0],sent[1]);
 assert.equal((await pollAndProcessPdvSaleClip(input,deps)).status,"ready");
 assert.equal(builds,1);assert.equal(removals,1);
 assert.ok(sent.every(body=>(body as {status:string}).status==="ready"));
});

import {makeFiscalClipCache} from "../agent/src/integrations/fiscal-clip-cache";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
test("bounded cache reopens only exact fiscal identity and verified bytes",async()=>{
 const root=await mkdtemp(path.join(tmpdir(),"monitoria-fiscal-cache-"));
 let clock=Date.now();const disk=async()=>({bavail:20*1024**3,bsize:1,blocks:100*1024**3});
 const cache=makeFiscalClipCache(async()=>root,()=>clock,disk);
 try{
  const source=path.join(root,"original.mp4"),bytes=Buffer.alloc(20000,5);
  await writeFile(source,bytes);
  await cache.store(job,source);
  const entry=await cache.load({...job,claimToken:zone,signedUrl:"https://storage.example.com/reissued"});
  assert.ok(entry);assert.deepEqual(await readFile(entry.path),bytes);entry.release();
  assert.equal(await cache.load({...job,zoneId:camera}),null);
  assert.equal(await cache.load({...job,clipStartsAt:"2026-11-11T18:47:51.000Z"}),null);
  await writeFile(entry.path,Buffer.alloc(20000,6));
  assert.equal(await cache.load(job),null,"changed bytes must never be reused");
  await cache.store(job,source);
  clock+=46*60_000;
  assert.equal(await cache.load(job),null,"expired local evidence is never reused");
  const full=makeFiscalClipCache(async()=>root,()=>clock,async()=>({bavail:1,bsize:1,blocks:100*1024**3}));
  await full.store(job,source);
  assert.equal(await full.load(job),null,"cache must respect the free-disk reserve");
 }finally{await rm(root,{recursive:true,force:true});}
});

test("local receipt video uses explicit Syndata source and claim, without legacy grant",async()=>{
 const local={...job,organizationId:id,branchCode:"1",terminalId:"2",localReceipt:{provider:"syndata",moduleId:id,saleId:"16011"}};
 assert.equal(validPdvSaleClipRequest(local),true);
 assert.equal(validPdvSaleClipRequest({...job,terminalId:"2"}),false);
 assert.equal(validPdvSaleClipRequest({...local,localReceipt:{...local.localReceipt,moduleId:"bad"}}),false);
 assert.equal(validPdvSaleClipRequest({...local,localReceipt:{...local.localReceipt,provider:"pdv_legal"}}),false);
 assert.equal(validPdvSaleClipRequest({...local,terminalId:"8CFE728B0857"}),false);
 let completed=0;
 const deps={
  request:async<T>(_base:string,_token:string,path:string,init?:RequestInit)=>{
   if(path.endsWith("/pending"))return {ok:true,request:local} as T;
   const body=JSON.parse(String(init?.body));
   assert.equal(body.claimToken,id);assert.equal(body.visualSubmitted,true);
   assert.equal(body.status,"ready");completed++;return {ok:true,status:"ready"} as T;
  },
  source:(cameraId:string)=>{assert.equal(cameraId,camera);return {buildIntegrationClip:async()=>({path:"/some/safe-location.mp4"})};},
  upload:async()=>({byteSize:17000,contentSha256:"a".repeat(64)}),
  probe:async()=>({durationSeconds:65}),
  preview:async()=>({byteSize:10000,sha256:"b".repeat(64)}),
  submitTemporal:async(input:Parameters<PdvSaleClipWorkerDependencies["submitTemporal"]>[0])=>{assert.equal(input.localClaim?.claimToken,id);assert.equal(input.localClaim?.moduleId,id);assert.equal(input.expected.terminalId,"2");return {status:"submitted" as const};},
 } as unknown as PdvSaleClipWorkerDependencies;
 const result=await pollAndProcessPdvSaleClip({enabled:true,apiBaseUrl:"https://monitoria.cam",
  agentToken:"secret",authorizedCamera:()=>true,captureGrant:()=>{assert.fail("legacy grant must not be used");}},deps);
 assert.equal(result.status,"ready");assert.equal(completed,1);
});

test("MP4 delegation preserves evidence and retries ACK only, even after a lost response",async()=>{
 for(const local of [true,false]){
  const request={...job,...(local?{organizationId:id,terminalId:"2",localReceipt:{provider:"syndata",moduleId:id,saleId:"16011"}}:{}),
    sampleFromMp4:local?"server":"worker"};
  let uploads=0,previews=0,acks=0,frames=0;
  const deps={
   request:async<T>(_base:string,_token:string,path:string,init?:RequestInit)=>{
    if(path.endsWith("/pending")){
     assert.equal(new Headers(init?.headers).get("x-monitoria-mp4-sampling"),"1");
     return {ok:true,request} as T;
    }
    const body=JSON.parse(String(init?.body));
    assert.equal(body.visualSubmitted,false);assert.equal(body.status,"ready");
    assert.equal(body.claimToken,id);assert.equal(body.byteSize,17000);assert.equal(body.previewByteSize,10000);
    if(++acks===1)throw Error("lost ACK");
    return {ok:true,duplicate:true} as T;
   },
   source:()=>({buildIntegrationClip:async()=>({path:"/some/safe-location.mp4"})}),
   upload:async()=>{uploads++;return {byteSize:17000,contentSha256:"a".repeat(64)};},
   preview:async()=>{previews++;return {byteSize:10000,sha256:"b".repeat(64)};},
   probe:async()=>({durationSeconds:65}),
   submitTemporal:async()=>{frames++;return {status:"submitted" as const};},
  } as unknown as PdvSaleClipWorkerDependencies;
  const result=await pollAndProcessPdvSaleClip({enabled:true,apiBaseUrl:"https://monitoria.cam",agentToken:"test",
   authorizedCamera:()=>true,captureGrant:()=>assert.fail("no grant needed")},deps);
  assert.equal(result.status,"ready");
  assert.deepEqual([uploads,previews,acks,frames],[1,1,2,0]);
 }
});

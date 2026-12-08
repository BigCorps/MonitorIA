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

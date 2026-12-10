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

const webhookJob={...job,branchCode:"test-store",terminalId:"POINT_N950__AB123",
 localReceipt:{provider:"mini_marketing",moduleId:id,saleId:"a".repeat(64)}};
test("webhook receipt identity requires explicit capability and preserves legacy",()=>{
 assert.equal(validPdvSaleClipRequest(webhookJob),false);
 assert.equal(validPdvSaleClipRequest(webhookJob,true),true);
 assert.equal(validPdvSaleClipRequest(job,true),true);
 assert.equal(validPdvSaleClipRequest({...webhookJob,terminalId:"A".repeat(61)},true),false);
 assert.equal(validPdvSaleClipRequest({...webhookJob,localReceipt:{...webhookJob.localReceipt,saleId:"123"}},true),false);
 assert.equal(validPdvSaleClipRequest({...webhookJob,localReceipt:{...webhookJob.localReceipt,provider:"syndata"}},true),false);
 assert.equal(validPdvSaleClipRequest({...webhookJob,localReceipt:undefined},true),false);
});
test("opt-in cloud worker advertises separate capability and delivers verified MP4 to shared recovery",async()=>{
 let uploaded=0,completed=0;
 const deps={
  request:async<T>(_base:string,_token:string,path:string,init?:RequestInit)=>{
   if(path.endsWith("/pending")){
    assert.equal(new Headers(init?.headers).get("x-monitoria-pdv-webhook-receipts"),"1");
    return {ok:true,request:webhookJob} as T;
   }
   assert.equal(path,"/api/agent/pdv/sale-clips/"+id+"/complete");
   const body=JSON.parse(String(init?.body));
   assert.equal(body.status,"ready");
   assert.equal(body.visualSubmitted,false);
   assert.equal(body.claimToken,id);completed++;
   return {ok:true} as T;
  },
  source:()=>({buildIntegrationClip:async(req:{requestId:string})=>{
   assert.equal(req.requestId,id);return {path:"/some/safe-location.mp4"};
  }}),
  upload:async()=>{uploaded++;return {byteSize:17000,contentSha256:"a".repeat(64)};},
  probe:async()=>({durationSeconds:65}),
  preview:async()=>({byteSize:10000,sha256:"b".repeat(64)}),
  submitTemporal:async()=>{throw Error("legacy submission forbidden");},
 } as unknown as PdvSaleClipWorkerDependencies;
 const result=await pollAndProcessPdvSaleClip({enabled:true,apiBaseUrl:"https://monitoria.cam",
  agentToken:"synthetic",webhookReceiptCapability:true,authorizedCamera:()=>true,
  captureGrant:()=>{throw Error("legacy grant forbidden");}},deps);
 assert.equal(result.status,"ready");assert.equal(uploaded,1);assert.equal(completed,1);
});

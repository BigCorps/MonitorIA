import test from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,randomUUID} from "node:crypto";
import {runPhase2dShadowWorker} from "../src/pdv-legal/phase2d-shadow-worker";
import {SHADOW_ORIGIN,SHADOW_PATH} from "../src/pdv-legal/phase2d-shadow-transport";
const now=Date.parse("2026-12-20T17:00:00Z"),key=generateKeyPairSync("ed25519").privateKey,video=Buffer.alloc(12000,7),sha=createHash("sha256").update(video).digest("hex"),etag='"'+"d".repeat(32)+'"';
function fixture(variant="ok"){
 const job=randomUUID(),lease=randomUUID(),calls:string[]=[];
 const q=new URLSearchParams({"X-Amz-Algorithm":"AWS4-HMAC-SHA256","X-Amz-Credential":"fake","X-Amz-Date":"20261220T170000Z","X-Amz-Expires":"45","X-Amz-SignedHeaders":variant==="unsigned-condition"?"host":"host;if-match","X-Amz-Signature":"b".repeat(64),"x-id":"GetObject"});
 const url="https://"+(variant==="wrong-origin"?"example.invalid":"xwejfayeackbrilipgrj.storage.supabase.co")+"/storage/v1/s3/pdv-sale-clips/"+[randomUUID(),randomUUID(),randomUUID()].join("/")+".mp4?"+q.toString();
 const mock=async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
  const target=String(input);
  assert.equal(init?.redirect,"error");
  if(target===SHADOW_ORIGIN+SHADOW_PATH){
   const data=JSON.parse(Buffer.from(init?.body as Buffer).toString());calls.push(data.action);
   assert.equal(data.jobId,job);
   if(data.action==="claim")return Response.json({code:"shadow_granted",leaseId:lease,url,sha256:sha,etag,byteSize:video.length,requestedDurationSeconds:60,expiresAt:new Date(now+45000).toISOString()},{headers:{"Cache-Control":"private, no-store"}});
   assert.equal(data.leaseId,lease);assert.equal(data.videoSha256,sha);assert.equal(data.gallery.frames.length,3);assert.equal(data.frames,undefined);assert.equal(data.url,undefined);
   return Response.json({code:"shadow_verified"},{headers:{"Cache-Control":"private, no-store"}});
  }
  assert.equal(target,url);calls.push("GET");
  assert.equal(new Headers(init?.headers).get("if-match"),etag);
  const content=variant==="wrong-hash"?Buffer.alloc(12000,8):Buffer.from(video);
  return new Response(content,{status:variant==="storage-precondition"?412:200,headers:{"Content-Type":"video/mp4",ETag:variant==="wrong-etag"?'"wrong"':etag,"Content-Length":String(content.length)}});
 };
 return {job,calls,deps:{fetch:mock as typeof fetch,clock:()=>now,inspect:(b:Buffer,d:number)=>{assert.equal(d,60);return {contentSha256:createHash("sha256").update(b).digest("hex"),byteSize:b.length,actualDurationSeconds:60};},extract:async()=>[0,1,2].map(i=>({offsetMs:i*2000,bytes:Buffer.alloc(2048,i)}))}};
}
test("2D shadow worker candidate: one conditional download and metadata-only ACK",async()=>{
 const f=fixture(),r=await runPhase2dShadowWorker(f.job,key,f.deps);
 assert.deepEqual(r,{status:"SHADOW_PASSED",stage:"verified",requests:3,customerWrites:0});assert.deepEqual(f.calls,["claim","GET","complete"]);
});
test("2D shadow worker candidate: no completion on wrong origin, unsigned condition, mismatch or failed precondition",async()=>{
 for(const variant of ["wrong-origin","unsigned-condition","wrong-hash","wrong-etag","storage-precondition"]){
  const f=fixture(variant),r=await runPhase2dShadowWorker(f.job,key,f.deps);
  assert.equal(r.status,"SHADOW_STOPPED",variant);assert.ok(!f.calls.includes("complete"));assert.ok(!JSON.stringify(r).includes("https://"));
  if(["wrong-origin","unsigned-condition"].includes(variant))assert.deepEqual(f.calls,["claim"]);
 }
});

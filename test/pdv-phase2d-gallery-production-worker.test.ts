import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,randomUUID,verify} from "node:crypto";
import {runProductionGalleryWorker} from "../src/pdv-legal/phase2d-gallery-worker";
import {GALLERY_ORIGIN,GALLERY_PATH,galleryHash,gallerySigningMessage,validateGalleryResult} from "../src/pdv-legal/phase2d-gallery-protocol";
import {parseSaleGallery,saleGalleryPaths} from "../src/pdv-legal/sale-display-gallery-production-policy";
const now=Date.parse("2026-12-20T17:00:00Z"),keys=generateKeyPairSync("ed25519"),video=Buffer.alloc(12000,9),sha=galleryHash(video),etag='"'+"d".repeat(32)+'"';
const jpeg=(i:number)=>{const b=Buffer.alloc(1024,i+2);b[0]=255;b[1]=216;b[b.length-2]=255;b[b.length-1]=217;return b;};
function fixture(variant="ok"){
 const jobId=randomUUID(),leaseId=randomUUID(),calls:string[]=[];
 const query=new URLSearchParams({"X-Amz-Algorithm":"AWS4-HMAC-SHA256","X-Amz-Credential":"fake","X-Amz-Date":"20261220T170000Z","X-Amz-Expires":"45","X-Amz-SignedHeaders":"host;if-match","X-Amz-Signature":"b".repeat(64),"x-id":"GetObject"});
 const url="https://"+(variant==="foreign"?"example.invalid":"xwejfayeackbrilipgrj.storage.supabase.co")+"/storage/v1/s3/pdv-sale-clips/"+[randomUUID(),randomUUID(),randomUUID()].join("/")+".mp4?"+query.toString();
 const send=(body:unknown)=>Response.json(body,{headers:{"Cache-Control":"private, no-store"}});
 const mock:typeof fetch=async(input,init)=>{
  const target=String(input);assert.equal(init?.redirect,"error");
  if(target===GALLERY_ORIGIN+GALLERY_PATH){
   const body=Buffer.from(init?.body as Buffer),h=new Headers(init?.headers),d=galleryHash(body);
   assert.equal(h.get("x-monitoria-2d-body-sha256"),d);
   assert.equal(verify(null,Buffer.from(gallerySigningMessage(h.get("x-monitoria-2d-time")!,h.get("x-monitoria-2d-id")!,d)),keys.publicKey,Buffer.from(h.get("x-monitoria-2d-signature")!,"base64")),true);
   const data=JSON.parse(body.toString());calls.push(data.action);
   if(data.action==="claim")return variant==="idle"?send({code:"gallery_idle"}):send({code:"gallery_granted",jobId,leaseId,url,sha256:sha,byteSize:video.length,etag,requestedDurationSeconds:60,actualDurationSeconds:60,expiresAt:new Date(now+45000).toISOString()});
   assert.equal(data.jobId,jobId);assert.equal(data.leaseId,leaseId);assert.equal(data.videoSha256,sha);
   assert.equal(data.gallery.version,1);assert.equal(data.gallery.jobId,undefined);assert.equal(data.images.length,3);
   assert.ok(validateGalleryResult(data.gallery,sha,60,data.images));
   const wrong=[...data.images];wrong[0]=jpeg(9).toString("base64");
   assert.equal(validateGalleryResult(data.gallery,sha,60,wrong),null);
   assert.equal(validateGalleryResult({...data.gallery,version:2,jobId},sha,60,data.images),null);
   return send({code:"gallery_saved"});
  }
  calls.push("GET");assert.equal(target,url);assert.equal(new Headers(init?.headers).get("if-match"),etag);
  const content=variant==="wrong-hash"?Buffer.alloc(video.length,1):Buffer.from(video);
  return new Response(content,{status:200,headers:{"Content-Type":"video/mp4",ETag:etag,"Content-Length":String(content.length)}});
 };
 return {calls,deps:{fetch:mock,clock:()=>now,inspect:(b:Buffer)=>({contentSha256:galleryHash(b),byteSize:b.length,actualDurationSeconds:60}),extract:async()=>[0,30000,59600].map((offsetMs,i)=>({offsetMs,bytes:jpeg(i)}))}};
}
test("production worker transfers checked output only, idle and invalid sources do not submit",async()=>{
 for(const [variant,status,actions] of [["ok","GALLERY_SAVED",["claim","GET","complete"]],["idle","GALLERY_IDLE",["claim"]],["foreign","GALLERY_DEFERRED",["claim"]],["wrong-hash","GALLERY_DEFERRED",["claim","GET"]]] as const){
  const f=fixture(variant),r=await runProductionGalleryWorker(keys.privateKey,f.deps);
  assert.equal(r.status,status);assert.deepEqual(f.calls,actions);assert.ok(!JSON.stringify(r).includes("https://"));
 }
});
test("server-owned version 2 job path cannot overwrite or address legacy images",()=>{
 const jobId=randomUUID(),data={version:2,jobId,videoSha256:sha,frames:["start","middle","end"].map((role,i)=>({role,offsetMs:i*1000,sha256:galleryHash(jpeg(i)),byteSize:1024}))};
 assert.ok(parseSaleGallery(data,sha));assert.equal(parseSaleGallery({...data,jobId:"../foreign"},sha),null);
 const base="org/camera/clip",legacy=saleGalleryPaths(base),versioned=saleGalleryPaths(base,jobId);
 assert.ok(versioned.every(p=>p.includes(jobId)&&!legacy.includes(p)));
 assert.throws(()=>saleGalleryPaths(base,"../foreign"));
});

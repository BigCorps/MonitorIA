import test from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {handlePhase2dShadow,shadowSigningMessage,SHADOW_ORIGIN,SHADOW_PATH,type ShadowDependencies,type ShadowGrant,type ShadowProof} from "../src/pdv-legal/phase2d-shadow-transport";
import {parseSaleGallery} from "../src/pdv-legal/sale-display-gallery-policy";

const keys=generateKeyPairSync("ed25519");
const publicKey=keys.publicKey.export({format:"der",type:"spki"}).toString("base64");
const fixed=Date.parse("2026-12-20T16:00:00.000Z"),sha="a".repeat(64);
const gallery={version:1,videoSha256:sha,frames:["start","middle","end"].map((role,i)=>({role,offsetMs:i*2000,sha256:String(i+1).repeat(64),byteSize:2048}))};
function fixture(){
 let now=fixed,state="pending",revoke=false;
 let claimed:ShadowGrant|undefined;
 const nonces=new Set<string>(),calls:string[]=[];
 const env:Record<string,string|undefined>={VERCEL_ENV:"production",MONITORIA_2D_SHADOW_ENABLED:"1",MONITORIA_2D_SHADOW_JOB_ID:randomUUID(),MONITORIA_2D_SHADOW_PUBLIC_KEY:publicKey,MONITORIA_2D_SHADOW_NOT_BEFORE:new Date(now-1000).toISOString(),MONITORIA_2D_SHADOW_UNTIL:new Date(now+600000).toISOString()};
 const jobId=env.MONITORIA_2D_SHADOW_JOB_ID!;
 const grant={organizationId:randomUUID(),cameraId:randomUUID(),clipId:randomUUID(),sha256:sha,byteSize:12345,etag:'"'+"d".repeat(32)+'"',requestedDurationSeconds:60,leaseUntil:now+120000,sourceUntil:now+240000,authorityUntil:now+180000};
 const eligible=(p:ShadowProof)=>!revoke&&p.jobId===jobId&&now<=p.requestDeadline&&now<p.windowDeadline;
 const deps:ShadowDependencies={
  parseGallery:parseSaleGallery,clock:()=>now,
  authority:{
   async claimAuthorized(p,leaseId){
    calls.push("claim");
    if(!eligible(p)||state!=="pending"||nonces.has(p.requestId))return null;
    nonces.add(p.requestId);state="granted";claimed={...grant,jobId,leaseId};return claimed;
   },
   async sealDelivery(p,g,urlUntil){
    calls.push("seal");
    if(!eligible(p)||state!=="granted"||g!==claimed||!nonces.has(p.requestId)||urlUntil>g.leaseUntil||urlUntil>g.sourceUntil||urlUntil>g.authorityUntil)return false;
    state="delivered";return true;
   },
   async completeAuthorized(c){
    calls.push("complete");
    if(!eligible(c)||state!=="delivered"||!claimed||now>=claimed.leaseUntil||c.leaseId!==claimed.leaseId||nonces.has(c.requestId)||c.videoSha256!==sha||c.byteSize!==grant.byteSize||JSON.stringify(c.gallery)!==JSON.stringify(gallery))return false;
    nonces.add(c.requestId);state="verified";return true;
   }
  },
  async signGet(key,at,ttl){
   calls.push("sign");
   const q=new URLSearchParams({"X-Amz-Algorithm":"AWS4-HMAC-SHA256","X-Amz-Credential":"fake/TEST","X-Amz-Date":at.toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z"),"X-Amz-Expires":String(ttl),"X-Amz-SignedHeaders":"host;if-match","X-Amz-Signature":"b".repeat(64),"x-id":"GetObject"});
   return "https://xwejfayeackbrilipgrj.storage.supabase.co/storage/v1/s3/pdv-sale-clips/"+key+"?"+q.toString();
  }
 };
 function request(body:unknown,options:{nonce?:string;time?:number;origin?:string;path?:string;key?:typeof keys.privateKey;contentType?:string;actual?:string}={}){
  const json=JSON.stringify(body),digest=createHash("sha256").update(json).digest("hex"),time=String(options.time??now),nonce=options.nonce??randomUUID();
  return new Request((options.origin??SHADOW_ORIGIN)+(options.path??SHADOW_PATH),{method:"POST",headers:{"content-type":options.contentType??"application/json","x-monitoria-2d-id":nonce,"x-monitoria-2d-time":time,"x-monitoria-2d-body-sha256":digest,"x-monitoria-2d-signature":sign(null,Buffer.from(shadowSigningMessage(time,nonce,digest)),options.key??keys.privateKey).toString("base64")},body:options.actual??json});
 }
 const run=(req:Request)=>handlePhase2dShadow(req,env,deps);
 const claim=()=>request({action:"claim",jobId});
 const ack=(leaseId:string,override:Record<string,unknown>={},nonce?:string)=>request({action:"complete",jobId,leaseId,videoSha256:sha,byteSize:grant.byteSize,gallery,...override},{nonce});
 return {env,deps,jobId,grant,calls,run,claim,ack,request,advance:(ms:number)=>{now+=ms;},revoke:()=>{revoke=true;}};
}

test("2D shadow disconnected transport: default off and fail closed for wrong scope, key, window, body and destination",async()=>{
 const f=fixture(),body={action:"claim",jobId:f.jobId};
 f.env.MONITORIA_2D_SHADOW_ENABLED="0";assert.equal((await f.run(f.claim())).status,404);
 f.env.MONITORIA_2D_SHADOW_ENABLED="1";
 f.env.MONITORIA_2D_SYNTHETIC_PUBLIC_KEY=publicKey;assert.equal((await f.run(f.claim())).status,404);
 delete f.env.MONITORIA_2D_SYNTHETIC_PUBLIC_KEY;
 for(const opts of [{origin:"https://vip.monitoria.cam"},{path:SHADOW_PATH+"?job=bad"},{path:"/api/internal/other"},{time:fixed-30001},{key:generateKeyPairSync("ed25519").privateKey},{contentType:"text/plain"},{actual:"{}"}])
  assert.ok((await f.run(f.request(body,opts))).status>=400);
 for(const payload of [{...body,jobId:randomUUID()},{...body,key:"other.mp4"},{...body,padding:"a".repeat(9000)},{action:"list",jobId:f.jobId}])
  assert.ok((await f.run(f.request(payload))).status>=400);
 assert.deepEqual(f.calls,[]);
});
test("2D shadow disconnected transport: one delivery, one completion, canonical gallery and no raw error",async()=>{
 const f=fixture(),nonce=randomUUID();
 const r=await f.run(f.request({action:"claim",jobId:f.jobId},{nonce}));
 assert.equal(r.status,200);assert.match(r.headers.get("cache-control")??"",/no-store/);
 const data=await r.json();const u=new URL(data.url);
 assert.deepEqual(f.calls,["claim","sign","seal"]);
 assert.equal(u.pathname,"/storage/v1/s3/pdv-sale-clips/"+[f.grant.organizationId,f.grant.cameraId,f.grant.clipId].join("/")+".mp4");
 assert.equal(u.searchParams.get("X-Amz-Expires"),"60");
 assert.equal(data.gallery,undefined);
 assert.equal((await f.run(f.request({action:"claim",jobId:f.jobId},{nonce}))).status,409);
 assert.equal((await f.run(f.claim())).status,409);
 assert.equal((await f.run(f.ack(data.leaseId,{},nonce))).status,409);
 assert.equal((await f.run(f.ack(randomUUID()))).status,409);
 assert.equal((await f.run(f.ack(data.leaseId,{gallery:{...gallery,frames:gallery.frames.slice(0,2)}}))).status,400);
 assert.equal((await f.run(f.ack(data.leaseId,{gallery:{...gallery,frames:gallery.frames.map((frame,i)=>i===0?{...frame,sha256:"f".repeat(64)}:frame)}}))).status,409);
 assert.equal((await f.run(f.ack(data.leaseId,{byteSize:12001}))).status,409);
 const completeNonce=randomUUID();
 assert.equal((await f.run(f.ack(data.leaseId,{},completeNonce))).status,200);
 assert.equal((await f.run(f.ack(data.leaseId,{},completeNonce))).status,409);
 assert.equal(f.calls.filter(x=>x==="sign").length,1);
});
test("2D shadow disconnected transport: signer URL never escapes on revoked, expired, wrong, duplicate or errored delivery",async()=>{
 for(const variant of ["revoke","expired","wrong-origin","duplicate","wrong-key","noncanonical","security-token","exception"]){
  const f=fixture(),original=f.deps.signGet;
  f.deps.signGet=async(...args)=>{
   const url=await original(...args);
   if(variant==="revoke")f.revoke();
   if(variant==="expired")f.advance(31000);
   if(variant==="wrong-origin")return url.replace("xwejfayeackbrilipgrj.storage.supabase.co","evil.invalid");
   if(variant==="duplicate")return url+"&X-Amz-Expires=600";
   if(variant==="wrong-key")return url.replace(f.grant.clipId,randomUUID());
   if(variant==="noncanonical")return url.replace("/pdv-sale-clips/","/pdv-sale-clips/extra/../");
   if(variant==="security-token")return url+"&X-Amz-Security-Token=fake";
   if(variant==="exception")throw new Error("do-not-leak-this-url:"+url);
   return url;
  };
  const r=await f.run(f.claim()),raw=await r.text();
  assert.ok(r.status>=400,variant);
  assert.doesNotMatch(raw,/https:|X-Amz|do-not-leak/);
  assert.equal((await f.run(f.claim())).status>=400,true);
 }
});
test("2D shadow disconnected transport: bounded URL lifetime and external revocation blocks ACK",async()=>{
 const f=fixture();f.grant.authorityUntil=fixed+19000;
 const r=await f.run(f.claim());assert.equal(r.status,200);
 const data=await r.json();assert.equal(new URL(data.url).searchParams.get("X-Amz-Expires"),"19");
 f.revoke();
 assert.equal((await f.run(f.ack(data.leaseId))).status,409);
});
test("2D shadow disconnected transport: contending requests get at most one sign and delivery",async()=>{
 const f=fixture();const rs=await Promise.all(Array.from({length:8},()=>f.run(f.claim())));
 assert.equal(rs.filter(r=>r.status===200).length,1);
 assert.equal(f.calls.filter(x=>x==="sign").length,1);
 assert.equal(f.calls.filter(x=>x==="seal").length,1);
});

test("2D shadow disconnected transport: delayed seal withholds the URL even if delivered",async()=>{
 const f=fixture(),original=f.deps.authority.sealDelivery.bind(f.deps.authority);
 f.deps.authority.sealDelivery=async(...args)=>{
  const sealed=await original(...args);f.advance(31000);return sealed;
 };
 const r=await f.run(f.claim());
 assert.equal(r.status,409);
 assert.doesNotMatch(await r.text(),/https:|X-Amz/);
 assert.equal((await f.run(f.claim())).status,409);
});

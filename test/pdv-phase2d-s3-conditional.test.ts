import test from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {handlePhase2dConditional} from "../src/pdv-legal/phase2d-s3-conditional-http";
import {conditionalSigningMessage,CONDITIONAL_PATH,CONDITIONAL_ORIGIN,conditionalSyntheticKey,CONDITIONAL_BUCKET} from "../src/pdv-legal/phase2d-s3-conditional-contract";
import {signConditionalSyntheticGet} from "../src/pdv-legal/phase2d-shadow-s3";
import {phase2dS3SigningMessage} from "../src/pdv-legal/phase2d-s3-synthetic-contract";
const pair=generateKeyPairSync("ed25519"),now=Date.parse("2026-12-20T17:00:00.000Z");
const env={VERCEL_ENV:"production",MONITORIA_2D_SYNTHETIC_ENABLED:"0",MONITORIA_2D_CONDITIONAL_ENABLED:"1",MONITORIA_2D_CONDITIONAL_NOT_BEFORE:new Date(now-1000).toISOString(),MONITORIA_2D_CONDITIONAL_UNTIL:new Date(now+600000).toISOString(),MONITORIA_2D_SYNTHETIC_PUBLIC_KEY:pair.publicKey.export({format:"der",type:"spki"}).toString("base64"),MONITORIA_2D_S3_ACCESS_KEY_ID:"fake-access",MONITORIA_2D_S3_SECRET_ACCESS_KEY:"fake-secret"};
const hash=(b:Buffer)=>createHash("sha256").update(b).digest("hex"),tag=(b:Buffer)=>'"'+createHash("md5").update(b).digest("hex")+'"';
function request(body:unknown,opts:{legacy?:boolean;url?:string;key?:typeof pair.privateKey;time?:number;id?:string}={}){
 const bytes=Buffer.from(JSON.stringify(body)),time=String(opts.time??now),id=opts.id??randomUUID(),sha=hash(bytes);
 const msg=(opts.legacy?phase2dS3SigningMessage:conditionalSigningMessage)(time,id,sha);
 return new Request(opts.url??CONDITIONAL_ORIGIN+CONDITIONAL_PATH,{method:"POST",body:bytes,headers:{"content-type":"application/json","x-monitoria-2d-time":time,"x-monitoria-2d-id":id,"x-monitoria-2d-body-sha256":sha,"x-monitoria-2d-signature":sign(null,Buffer.from(msg),opts.key??pair.privateKey).toString("base64")}});
}
function fixture(variant="ok"){
 let clock=now;
 const objects=new Map<string,Buffer>(),signed=new Map<string,{run:string;condition:string|null}>(),calls:string[]=[];
 const store={
  async create(run:string,b:Buffer){calls.push("create");if(variant==="collision"||objects.has(run))return false;objects.set(run,Buffer.from(b));return true;},
  async replaceOwned(run:string,b:Buffer){calls.push("replace");assert.ok(objects.has(run));if(variant==="replace-fail")return false;objects.set(run,Buffer.from(b));return true;},
  async removeOwned(run:string){calls.push("remove");if(variant==="cleanup-fail")return false;return objects.delete(run);},
 };
 const signer:typeof signConditionalSyntheticGet=async(creds,run,at,ttl,condition)=>{
  const url=await signConditionalSyntheticGet(creds,run,at,ttl,condition);
  assert.ok(new URL(url).pathname.endsWith("/"+CONDITIONAL_BUCKET+"/"+conditionalSyntheticKey(run)));
  signed.set(url,{run,condition});return url;
 };
 const fetcher=async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
  assert.equal(init?.redirect,"error");assert.equal(init?.cache,"no-store");
  const info=signed.get(String(input));assert.ok(info);
  const bytes=objects.get(info.run);assert.ok(bytes);
  const condition=new Headers(init?.headers).get("if-match");
  let status=200;
  if(info.condition!==condition&&variant!=="ignore-signature")status=403;
  else if(info.condition!==null&&condition!==tag(bytes)&&variant!=="ignore-stale")status=412;
  const headers={"content-type":"video/mp4","etag":tag(bytes),"cf-cache-status":variant==="cache-hit"?"HIT":"DYNAMIC"};
  calls.push("GET:"+status);
  return new Response(status===200?Buffer.from(bytes):Buffer.from("synthetic test refusal"),{status,headers});
 };
 return {calls,objects,store,advance:(ms:number)=>{clock+=ms;},run:(r:Request,cfg=env)=>handlePhase2dConditional(r,cfg,()=>store,{clock:()=>clock,fetch:fetcher as typeof fetch,signer})};
}
test("2D conditional synthetic proof: independent gates, signature, fixed action",async()=>{
 const f=fixture();
 for(const [r,cfg,status] of [
  [request({action:"prove"}),{...env,MONITORIA_2D_CONDITIONAL_ENABLED:"0",MONITORIA_2D_SYNTHETIC_ENABLED:"1"},404],
  [request({action:"prove"}),{...env,VERCEL_ENV:"preview"},404],
  [request({action:"prove"}),{...env,MONITORIA_2D_CONDITIONAL_UNTIL:new Date(now+3600000).toISOString()},404],
  [request({action:"prove"}),{...env,MONITORIA_2D_S3_SECRET_ACCESS_KEY:""},404],
  [request({action:"prove"},{legacy:true}),env,401],
  [request({action:"prove"},{key:generateKeyPairSync("ed25519").privateKey}),env,401],
  [request({action:"prove"},{time:now-60001}),env,401],
  [request({action:"prove",path:"real.mp4"}),env,400],
  [request({action:"prove"},{url:CONDITIONAL_ORIGIN+CONDITIONAL_PATH+"?key=real"}),env,400],
  [request({action:"prove"}),{...env,MONITORIA_2D_CONDITIONAL_UNTIL:new Date(now+60000).toISOString()},403],
 ] as const)assert.equal((await f.run(r,cfg)).status,status);
 assert.deepEqual(f.calls,[]);
});
test("2D conditional synthetic proof: exact 200/403/412 sequence, own fixture removed",async()=>{
 const f=fixture(),r=await f.run(request({action:"prove"}));assert.equal(r.status,200);
 const data=await r.json();assert.equal(data.code,"SYNTHETIC_CONDITIONAL_PASSED");
 assert.deepEqual(data.statuses,{initial:200,matching:200,missing:403,tampered:403,stale:412,new_object:200,new_matching:200});
 assert.equal(data.storageGets,7);assert.equal(data.syntheticWrites,3);assert.equal(data.customerReads,0);assert.equal(data.customerWrites,0);assert.equal(data.cleanup,"OK");
 assert.equal(f.objects.size,0);assert.equal(f.calls[0],"create");assert.equal(f.calls.at(-1),"remove");assert.doesNotMatch(JSON.stringify(data),/X-Amz|https:|fake-secret/);
});
test("2D conditional synthetic proof: fails closed on ignored signature, stale ETag, cache or overwrite; never removes another object's collision",async()=>{
 for(const variant of ["ignore-signature","ignore-stale","cache-hit","replace-fail","collision"]){
  const f=fixture(variant),r=await f.run(request({action:"prove"}));assert.ok(r.status>=400,variant);
  if(variant==="collision")assert.deepEqual(f.calls,["create"]);
  else{assert.equal(f.objects.size,0);assert.equal(f.calls.at(-1),"remove");}
 }
});
test("2D conditional synthetic proof: cleanup retry is HMAC-bound to exact created object",async()=>{
 const f=fixture("cleanup-fail"),r=await f.run(request({action:"prove"}));assert.equal(r.status,503);
 const data=await r.json();assert.equal(data.cleanup,"RETRY_REQUIRED");assert.equal(f.objects.size,1);
 const before=f.calls.length;
 assert.equal((await f.run(request({...data.cleanupRequest,run:randomUUID()+"-"+now}))).status,403);
 assert.equal((await f.run(request({...data.cleanupRequest,receipt:"0".repeat(64)}))).status,403);
 assert.equal(f.calls.length,before);
 assert.equal((await f.run(request(data.cleanupRequest))).status,403);
 f.advance(66000);
 assert.equal((await f.run(request(data.cleanupRequest,{time:now+66000}))).status,503);
});

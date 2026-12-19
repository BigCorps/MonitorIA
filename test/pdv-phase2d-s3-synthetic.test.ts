import test from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {handlePhase2dS3,signFixedSyntheticGet} from "../src/pdv-legal/phase2d-s3-synthetic-http";
import {phase2dS3SigningMessage,PHASE2D_S3_PATH,PHASE2D_S3_ORIGIN,PHASE2D_S3_BASE,PHASE2D_S3_BUCKET,phase2dS3Key,PHASE2D_S3_SHA,PHASE2D_S3_SIZE} from "../src/pdv-legal/phase2d-s3-synthetic-contract";
import {phase2dSyntheticSigningMessage} from "../src/pdv-legal/phase2d-synthetic-contract";
const pair=generateKeyPairSync("ed25519"),other=generateKeyPairSync("ed25519"),now=Date.now();
const config={VERCEL_ENV:"production",MONITORIA_2D_SYNTHETIC_ENABLED:"1",MONITORIA_2D_SYNTHETIC_NOT_BEFORE:new Date(now-3000).toISOString(),MONITORIA_2D_SYNTHETIC_UNTIL:new Date(now+600000).toISOString(),MONITORIA_2D_SYNTHETIC_PUBLIC_KEY:pair.publicKey.export({format:"der",type:"spki"}).toString("base64"),MONITORIA_2D_S3_ACCESS_KEY_ID:"FAKE_ACCESS_KEY",MONITORIA_2D_S3_SECRET_ACCESS_KEY:"FAKE_SECRET"};
const sha=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
function request(body:unknown,opts:{key?:typeof pair.privateKey;url?:string;at?:number;legacy?:boolean;actual?:string;id?:string}={}){
 const bytes=Buffer.from(JSON.stringify(body)),requestId=opts.id??randomUUID(),timestamp=String(opts.at??now),digest=sha(bytes);
 const message=(opts.legacy?phase2dSyntheticSigningMessage:phase2dS3SigningMessage)(timestamp,requestId,digest);
 const signature=sign(null,Buffer.from(message),opts.key??pair.privateKey).toString("base64");
 return new Request(opts.url??"https://monitoria.cam"+PHASE2D_S3_PATH,{method:"POST",headers:{"content-type":"application/json","x-monitoria-2d-time":timestamp,"x-monitoria-2d-id":requestId,"x-monitoria-2d-body-sha256":digest,"x-monitoria-2d-signature":signature},body:opts.actual??bytes.toString()});
}
test("fixed synthetic S3 URL signs exact host/path/60 second TTL without returning the secret",async()=>{
 const run=randomUUID()+"-"+now;
 const u=new URL(await signFixedSyntheticGet({accessKeyId:"FAKE_ACCESS_KEY",secretAccessKey:"FAKE_SECRET"},new Date(now),run));
 assert.equal(u.origin,PHASE2D_S3_ORIGIN);assert.equal(u.pathname,PHASE2D_S3_BASE+"/"+PHASE2D_S3_BUCKET+"/"+phase2dS3Key(run));
 assert.equal(u.searchParams.get("X-Amz-Expires"),"60");assert.equal(u.searchParams.has("X-Amz-Security-Token"),false);assert.equal(u.search.includes("FAKE_SECRET"),false);
});
test("production, signed exact scope, strict shape, fresh time and independent signature required before storage",async()=>{
 const absent=()=>{throw new Error("must never reach storage");};
 for(const [req,env,status] of [
  [request({action:"prepare"}),{...config,VERCEL_ENV:"preview"},404],
  [request({action:"prepare"}),{...config,MONITORIA_2D_S3_SECRET_ACCESS_KEY:""},404],
  [request({action:"prepare"}),{...config,MONITORIA_2D_SYNTHETIC_ENABLED:"0"},404],
  [request({action:"prepare"},{legacy:true}),config,401],
  [request({action:"prepare"},{key:other.privateKey}),config,401],
  [request({action:"prepare"},{at:now-60001}),config,401],
  [request({action:"prepare"},{url:"https://preview.vercel.app"+PHASE2D_S3_PATH}),config,404],
  [request({action:"prepare"},{url:"https://monitoria.cam"+PHASE2D_S3_PATH+"?path=real"}),config,400],
  [request({action:"prepare",path:"real"}),config,400],
  [request({action:"prepare"},{actual:'{"action":"cleanup"}'}),config,401],
  [request({action:"prepare"}),{...config,MONITORIA_2D_SYNTHETIC_UNTIL:new Date(now+64000).toISOString()},403],
 ] as const){assert.equal((await handlePhase2dS3(req,env,absent,()=>now)).status,status);}
});
test("create exact fixture once per signed request, conflict refuses new URL, cleanup needs matching receipt after expiry",async()=>{
 const objects=new Set<string>();let created=0,removed=0,signed=0,clock=now;
 const backing=()=>({create:async(run:string,bytes:Buffer)=>{assert.equal(sha(bytes),PHASE2D_S3_SHA);assert.equal(bytes.length,PHASE2D_S3_SIZE);if(objects.has(run))return false;objects.add(run);created++;return true;},remove:async(run:string)=>{objects.delete(run);removed++;return true;}});
 const signer:typeof signFixedSyntheticGet=async(creds,date,run)=>{signed++;return signFixedSyntheticGet(creds,date,run);};
 const id=randomUUID(),prepare=()=>request({action:"prepare"},{id});
 const response=await handlePhase2dS3(prepare(),config,backing,()=>clock,signer);
 assert.equal(response.status,200);assert.match(response.headers.get("cache-control")??"",/no-store/);
 const data=await response.json();assert.equal(data.sha256,PHASE2D_S3_SHA);assert.equal(data.expiresIn,60);
 assert.equal(data.cleanup.run,id+"-"+now);
 assert.equal((await handlePhase2dS3(prepare(),config,backing,()=>clock,signer)).status,409);
 assert.equal((await handlePhase2dS3(request(data.cleanup),config,backing,()=>clock)).status,403);
 const second=await (await handlePhase2dS3(request({action:"prepare"}),config,backing,()=>clock,signer)).json();
 clock=data.cleanup.notBefore+1;
 assert.equal((await handlePhase2dS3(request(data.cleanup,{key:other.privateKey,at:clock}),config,backing,()=>clock)).status,401);
 assert.equal((await handlePhase2dS3(request({...data.cleanup,run:second.cleanup.run},{at:clock}),config,backing,()=>clock)).status,403);
 assert.equal((await handlePhase2dS3(request({...data.cleanup,receipt:"0".repeat(64)},{at:clock}),config,backing,()=>clock)).status,403);
 assert.equal((await handlePhase2dS3(request(data.cleanup,{at:clock}),config,backing,()=>clock)).status,200);
 assert.equal((await handlePhase2dS3(prepare(),config,backing,()=>clock,signer)).status,401);
 assert.deepEqual({created,removed,signed,objects:[...objects]},{created:2,removed:1,signed:2,objects:[second.cleanup.run]});
});
test("signing failure cleans only the fixture created by this request",async()=>{
 let removed=0;
 const backing=()=>({create:async()=>true,remove:async()=>{removed++;return true;}});
 const response=await handlePhase2dS3(request({action:"prepare"}),config,backing,()=>now,async()=>{throw new Error("SENSITIVE ERROR");});
 assert.equal(response.status,503);assert.equal(removed,1);assert.doesNotMatch(await response.text(),/SENSITIVE ERROR/);
});

import test from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {gunzipSync} from "node:zlib";
import {handlePhase2dSynthetic,PHASE2D_SYNTHETIC_BODY_MAX} from "../src/pdv-legal/phase2d-synthetic-http";
import {PHASE2D_SYNTHETIC_FIXTURE as fixture,PHASE2D_SYNTHETIC_PATH,phase2dSyntheticSigningMessage} from "../src/pdv-legal/phase2d-synthetic-contract";
import {extractSaleDisplayFrames} from "../src/pdv-legal/recovered-video-frames";
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex"),now=Date.now();
const pair=generateKeyPairSync("ed25519"),other=generateKeyPairSync("ed25519");
const env={MONITORIA_2D_SYNTHETIC_ENABLED:"1",MONITORIA_2D_SYNTHETIC_NOT_BEFORE:new Date(now-3000).toISOString(),MONITORIA_2D_SYNTHETIC_UNTIL:new Date(now+600000).toISOString(),MONITORIA_2D_SYNTHETIC_PUBLIC_KEY:pair.publicKey.export({format:"der",type:"spki"}).toString("base64")};
function request(body:unknown,opts:{key?:typeof pair.privateKey;at?:number;id?:string;actual?:string;url?:string}={}){
 const bytes=Buffer.from(JSON.stringify(body)),requestId=opts.id??randomUUID(),timestamp=String(opts.at??now),digest=sha(bytes);
 const signature=sign(null,Buffer.from(phase2dSyntheticSigningMessage(timestamp,requestId,digest)),opts.key??pair.privateKey).toString("base64");
 return new Request(opts.url??"https://monitoria.cam"+PHASE2D_SYNTHETIC_PATH,{method:"POST",headers:{"content-type":"application/json","x-monitoria-2d-time":timestamp,"x-monitoria-2d-id":requestId,"x-monitoria-2d-body-sha256":digest,"x-monitoria-2d-signature":signature},body:opts.actual??bytes.toString()});
}
test("synthetic route fails closed, validates dedicated key, time, path and body before any fixture",async()=>{
 const prep={action:"fixture"};
 for(const config of [{}, {...env,MONITORIA_2D_SYNTHETIC_UNTIL:new Date(now).toISOString()}, {...env,MONITORIA_2D_SYNTHETIC_UNTIL:new Date(now+72*3600000).toISOString()}, {...env,MONITORIA_2D_SYNTHETIC_PUBLIC_KEY:"wrong"}]){
  assert.equal((await handlePhase2dSynthetic(request(prep),config,()=>now)).status,404);
 }
 assert.equal((await handlePhase2dSynthetic(new Request("https://monitoria.cam"+PHASE2D_SYNTHETIC_PATH,{method:"POST",headers:{"content-type":"application/json"},body:"{}"}),env,()=>now)).status,401);
 assert.equal((await handlePhase2dSynthetic(request(prep,{key:other.privateKey}),env,()=>now)).status,401);
 assert.equal((await handlePhase2dSynthetic(request(prep,{at:now-60001}),env,()=>now)).status,401);
 assert.equal((await handlePhase2dSynthetic(request(prep,{at:now+60001}),env,()=>now)).status,401);
 assert.equal((await handlePhase2dSynthetic(request(prep,{actual:'{"action":"other"}'}),env,()=>now)).status,401);
 assert.equal((await handlePhase2dSynthetic(request(prep,{url:"https://monitoria.cam"+PHASE2D_SYNTHETIC_PATH+"?object=real"}),env,()=>now)).status,400);
 assert.equal((await handlePhase2dSynthetic(request({action:"fixture",organizationId:randomUUID()}),env,()=>now)).status,400);
 assert.equal((await handlePhase2dSynthetic(request({action:"fixture",padding:"x".repeat(PHASE2D_SYNTHETIC_BODY_MAX)}),env,()=>now)).status,413);
 let reads=0;assert.equal((await handlePhase2dSynthetic(request(prep),env,()=>reads++===0?now:now+600000)).status,401);
 const r=await handlePhase2dSynthetic(request(prep),env,()=>now);
 assert.equal(r.status,200);assert.match(r.headers.get("cache-control")!,/no-store/);assert.deepEqual((await r.json()).fixture,fixture);
});
test("manifests and bytes must be exactly the pinned synthetic fixture; repeat is harmless (no persisted work)",async()=>{
 const root=mkdtempSync(join(tmpdir(),"monitoria-2d-http-fixture-"));
 try{
  const exe=join(root,"ffmpeg"),path=join(root,"synthetic.mp4");
  const binary=gunzipSync(readFileSync("runtime-assets/pdv/ffmpeg.gz"));
  assert.equal(sha(binary),"e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99");
  writeFileSync(exe,binary,{mode:0o500});
  execFileSync(exe,["-nostdin","-hide_banner","-loglevel","error","-f","lavfi","-i","testsrc2=size=1280x720:rate=15","-t","15","-an","-c:v","libx264","-preset","ultrafast","-threads","1","-b:v","650k","-maxrate","850k","-bufsize","1300k","-movflags","+faststart","-f","mp4",path],{timeout:60000});
  const b=readFileSync(path);assert.equal(b.length,fixture.byteSize);assert.equal(sha(b),fixture.videoSha256);
  const frames=await extractSaleDisplayFrames(b,fixture.seconds);
  const proof={action:"verify",gallery:fixture.gallery,frames:frames.map(f=>f.bytes.toString("base64"))};
  const requestId=randomUUID();
  for(let i=0;i<2;i++){
   const r=await handlePhase2dSynthetic(request(proof,{id:requestId}),env,()=>now);
   assert.equal(r.status,200);assert.deepEqual(await r.json(),{code:"SYNTHETIC_HTTPS_PASSED",requestId,frames:3,productionWrites:0,storageRequests:0});
  }
  const changed=Buffer.from(frames[0]!.bytes);changed[22]^=1;
  assert.equal((await handlePhase2dSynthetic(request({...proof,frames:[changed.toString("base64"),...proof.frames.slice(1)]}),env,()=>now)).status,400);
  assert.equal((await handlePhase2dSynthetic(request({...proof,gallery:{...fixture.gallery,videoSha256:"a".repeat(64)}}),env,()=>now)).status,400);
  assert.equal((await handlePhase2dSynthetic(request({...proof,storagePath:"real/path"}),env,()=>now)).status,400);
 }finally{rmSync(root,{recursive:true,force:true});}
});

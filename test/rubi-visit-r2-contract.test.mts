import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {verifyRubiVisitObject,visitObjectBinding,visitObjectKey,validatedRubiGet,type ExpectedVisit,type RawGet,type OpenGet} from "../src/pdv-legal/rubi-visit-r2-contract.ts";
const now=1800000000000;
const signal=()=>new AbortController().signal;
const scope={organization:"org",unit:"unit",establishment:"site",installation:"install",camera:"camera-a",scope:"a".repeat(64),repository:"repo"};
const scopes=[scope,{...scope,camera:"camera-b",scope:"b".repeat(64)}];
const obj={...scope,visit:"visit-1",object:"object-1",generation:"gen-1",etag:"etag-opaque"};
const bytes=Buffer.from("artificial only");
const expected:ExpectedVisit={object:obj,sha256:createHash("sha256").update(bytes).digest("hex"),byteSize:bytes.length,captureStartMs:now-10000,captureEndMs:now-5000,expiresMs:now+60000};
const key="visitas/v1/7607b0aa05dd4758100926186f7efcb1082aa2a0f91c06333c32f3c1c32b42ac.mp4";
function headers(){return ["Content-Type","video/mp4","ETag",'"etag-opaque"',"x-amz-meta-rubi-vinculo",visitObjectBinding(obj),"x-amz-meta-rubi-versao","gen-1","Content-Length",String(bytes.length)];}
function mock(options:Partial<RawGet>={}){let calls=0,closed=0;const open:OpenGet=async(k,c,s)=>{
 calls++;assert.equal(k,key);assert.equal(c,'"etag-opaque"');assert.equal(s.aborted,false);
 return {status:200,headers:headers(),body:(async function*(){yield bytes.subarray(0,4);yield bytes.subarray(4);})(),close:()=>{closed++},...options};
 };return {open,counts:()=>[calls,closed]};}
const verify=(m:ReturnType<typeof mock>,e=expected,ss=scopes,clock=()=>now,abort=signal())=>verifyRubiVisitObject(ss,e,m.open,abort,clock);
test("native adapter uses Python candidate's exact key and independent ETag",async()=>{
 assert.equal(visitObjectKey(obj),key);
 assert.notEqual(visitObjectKey({...obj,generation:"gen-2"}),key);
 const m=mock();assert.equal(await verify(m),true);assert.deepEqual(m.counts(),[1,1]);
});
test("wrong repository/installation/scope or invalid pair never reaches transport",async()=>{
 for(const e of [{...obj,repository:"other"},{...obj,installation:"other"},{...obj,scope:"c".repeat(64)}]){
  const m=mock();assert.equal(await verify(m,{...expected,object:e}),false);assert.deepEqual(m.counts(),[0,0]);
 }
 const m=mock();assert.equal(await verify(m,expected,[scope,scope]),false);assert.deepEqual(m.counts(),[0,0]);
});
test("raw HTTP headers must preserve identity without ambiguity",async()=>{
 for(const h of [...["ETag","Content-Encoding","Content-Range","Location","Transfer-Encoding","x-amz-delete-marker"].map(n=>[...headers(),n,"invalid"]),headers().map(x=>x==="gen-1"?"gen-2":x),[...headers(),"cf-cache-status","HIT"]]){
  const m=mock({headers:h});assert.equal(await verify(m),false);assert.deepEqual(m.counts(),[1,1]);
 }
});
test("conditional failure or changed/truncated/excessive body does not confirm",async()=>{
 for(const status of [206,302,404,412]){const m=mock({status});assert.equal(await verify(m),false);assert.deepEqual(m.counts(),[1,1]);}
 for(const payload of [Buffer.alloc(bytes.length),bytes.subarray(1),Buffer.concat([bytes,bytes])]){
  const m=mock({body:(async function*(){yield payload;})()});assert.equal(await verify(m),false);assert.deepEqual(m.counts(),[1,1]);
 }
});
test("expiration from capture, cancellation and backward clock prevent confirmation",async()=>{
 const m=mock();assert.equal(await verify(m,{...expected,captureStartMs:now-168*3600000,captureEndMs:now-168*3600000+1000}),false);
 assert.deepEqual(m.counts(),[0,0]);
 const ctl=new AbortController();const c=mock({body:(async function*(){yield bytes;ctl.abort();})()});
 assert.equal(await verify(c,expected,scopes,()=>now,ctl.signal),false);assert.deepEqual(c.counts(),[1,1]);
 let calls=0;const d=mock();assert.equal(await verify(d,expected,scopes,()=>calls++<2?now:now-1),false);assert.deepEqual(d.counts(),[1,1]);
 const f=mock({close:()=>{throw Error("close_failed");}});assert.equal(await verify(f),false);
});
test("SDK-generated destination checked before raw transport; no unsigned condition",()=>{
 const origin="https://"+"c".repeat(32)+".r2.cloudflarestorage.com",bucket="private-test";
 const u=new URL(origin+"/"+bucket+"/"+key);
 for(const [k,v] of Object.entries({"X-Amz-Algorithm":"AWS4-HMAC-SHA256","X-Amz-Credential":"FAKE/20261230/auto/s3/aws4_request","X-Amz-Date":"20261230T040000Z","X-Amz-Expires":"10","X-Amz-SignedHeaders":"host;if-match","X-Amz-Signature":"a".repeat(64),"X-Amz-Content-Sha256":"UNSIGNED-PAYLOAD","x-id":"GetObject"}))u.searchParams.set(k,v);
 assert.equal(validatedRubiGet(u.href,origin,bucket,key).href,u.href);
 for(const mutate of [(x:URL)=>x.searchParams.set("X-Amz-SignedHeaders","host"),(x:URL)=>x.searchParams.append("X-Amz-SignedHeaders","host;if-match"),(x:URL)=>x.searchParams.set("versionId","fake"),(x:URL)=>x.hostname="invalid.example",(x:URL)=>x.pathname="/wrong/"+key,(x:URL)=>x.searchParams.set("X-Amz-Expires","60")]){
  const x=new URL(u.href);mutate(x);assert.throws(()=>validatedRubiGet(x.href,origin,bucket,key));
 }
});

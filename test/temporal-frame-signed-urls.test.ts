import test from "node:test";
import assert from "node:assert/strict";
import {signTemporalFrameUrls} from "../src/pdv-legal/temporal-frame-signed-urls";

const origin="https://test-project.supabase.co";
const bucket="pdv-temporal-frames";
const uuid=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const path=(n:number)=>`${uuid(1)}/${uuid(2)}/${uuid(n+3)}/${n.toString(16).padStart(64,"0")}.jpg`;
const signed=(p:string)=>({path:p,error:null,signedUrl:`${origin}/storage/v1/object/sign/${bucket}/${p}?token=test-only`});

test("64 immutable frames use one signing call and the original requested TTL",async()=>{
 const paths=Array.from({length:64},(_,i)=>path(i));let calls=0;
 const urls=await signTemporalFrameUrls(paths,42,origin,bucket,async(input,ttl)=>{
  calls++;assert.deepEqual(input,paths);assert.equal(ttl,42);
  return {error:null,data:input.map(signed).reverse()};
 });
 assert.equal(calls,1);assert.equal(urls.size,64);
 for(const p of paths)assert.equal(urls.get(p)?.pathname,`/storage/v1/object/sign/${bucket}/${p}`);
});

test("duplicate immutable objects are signed once without replacing manifest order",async()=>{
 const paths=[path(1),path(1),path(2)];
 const urls=await signTemporalFrameUrls(paths,60,origin,bucket,async input=>{
  assert.deepEqual(input,[path(1),path(2)]);return {error:null,data:input.map(signed)};
 });
 assert.deepEqual(paths.map(p=>urls.get(p)?.pathname),paths.map(p=>`/storage/v1/object/sign/${bucket}/${p}`));
});

test("batch rejects missing, duplicate, extra, erroneous and mismatched signed objects",async()=>{
 const paths=[path(1),path(2)];
 const cases=[
  {data:[signed(paths[0]!)],error:null},
  {data:[signed(paths[0]!),signed(paths[0]!)],error:null},
  {data:[signed(paths[0]!),signed(path(3))],error:null},
  {data:[signed(paths[0]!),{...signed(paths[1]!),error:"failed"}],error:null},
  {data:null,error:"unavailable"},
  {data:[signed(paths[0]!),{...signed(paths[1]!),signedUrl:signed(paths[0]!).signedUrl}],error:null},
  {data:[signed(paths[0]!),{...signed(paths[1]!),signedUrl:signed(paths[1]!).signedUrl.replace(origin,"https://external.invalid")}],error:null},
  {data:[signed(paths[0]!),{...signed(paths[1]!),signedUrl:signed(paths[1]!).signedUrl.replace(bucket,"event-keyframes")}],error:null},
  {data:[signed(paths[0]!),{...signed(paths[1]!),signedUrl:signed(paths[1]!).signedUrl.replace("?token=test-only","")}],error:null},
 ];
 for(const result of cases)await assert.rejects(signTemporalFrameUrls(paths,60,origin,bucket,async()=>result),/joint_frame_(sign_unavailable|scope)/);
});

test("scope, expiration and cancellation fail before any invalid signing request",async()=>{
 const noSign=async()=>{assert.fail("must not sign");};
 for(const ttl of [0,91,NaN,1.1])await assert.rejects(signTemporalFrameUrls([path(1),path(2)],ttl,origin,bucket,noSign));
 await assert.rejects(signTemporalFrameUrls([path(1),"../../private.jpg"],60,origin,bucket,noSign),/joint_frame_scope/);
 await assert.rejects(signTemporalFrameUrls([path(1),path(2)],60,"http://test.invalid",bucket,noSign),/joint_frame_scope/);
 const c=new AbortController();c.abort();
 await assert.rejects(signTemporalFrameUrls([path(1),path(2)],60,origin,bucket,noSign,c.signal));
 const d=new AbortController();
 await assert.rejects(signTemporalFrameUrls([path(1),path(2)],60,origin,bucket,async paths=>{
  d.abort();return {error:null,data:paths.map(signed)};
 },d.signal));
});

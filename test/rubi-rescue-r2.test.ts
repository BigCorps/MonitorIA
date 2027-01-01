import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {Readable} from "node:stream";
import {GetObjectCommand,ListObjectsV2Command,S3Client} from "@aws-sdk/client-s3";
import {listRescueObjects,readRescueObject,verifiedFragmentSlot} from "../src/pdv-legal/rubi-rescue-r2";

const media={enabled:true,bucket:"monitoria-rubi-producao",accountId:"0".repeat(32),accessKeyId:"fixture",secretAccessKey:"fixture",
 scope:["a","b"].map(camera=>({organization:"example",unit:"unit",establishment:"shop",installation:"i",camera,scope:"2".repeat(64),repository:"private"}))};
const sd="1".repeat(64),prefix="resgate-caixa/v1/"+sd+"/2026-12-31/videos/";
const bytes=Buffer.from("fixture"),hash=createHash("sha256").update(bytes).digest("hex");
const obj={name:"CAIXA-002400-002420-007-"+hash+".mp4",size:bytes.length,etag:'"test"'};
const entry={Key:prefix+obj.name,ETag:obj.etag,Size:obj.size};
const ok={$metadata:{httpStatusCode:200}};
const error={message:"rubi_rescue_unavailable"};
const sdk=S3Client.prototype as unknown as {send:(cmd:unknown)=>Promise<unknown>};

test("lists only the scoped day, including partial clips and a smaller retained set",async t=>{
 const contents=[entry,{...entry,Key:prefix+"PARCIAL-2-"+obj.name}];
 const stub=t.mock.method(sdk,"send",async(cmd:unknown)=>{
  assert.ok(cmd instanceof ListObjectsV2Command);
  assert.deepEqual(cmd.input,{Bucket:media.bucket,Prefix:prefix,MaxKeys:126});
  return {...ok,IsTruncated:false,Contents:contents};
 });
 assert.deepEqual(await listRescueObjects(media,sd),[obj,{...obj,name:"PARCIAL-2-"+obj.name}]);
 contents.length=0;assert.deepEqual(await listRescueObjects(media,sd),[]);
 assert.equal(stub.mock.callCount(),2);
});
test("rejects malformed or mixed scopes and invalid descriptors before transport",async t=>{
 const stub=t.mock.method(sdk,"send",async()=>{throw Error("unreachable");});
 for(const invalid of [{enabled:false},{bucket:"other"},{scope:[media.scope[0],media.scope[0]]},
  {scope:[media.scope[0],{...media.scope[1],organization:"other"}]}]){
  await assert.rejects(listRescueObjects({...media,...invalid},sd),error);
 }
 await assert.rejects(listRescueObjects(media,"../"),error);
 for(const patch of [{name:"../"+obj.name},{name:"PARCIAL-3-"+obj.name},{name:obj.name.replace("CAIXA","GERAL")},
  {name:obj.name.replace("002400","240000")},{etag:"*"},{size:0},{size:21*1024*1024+1}]){
  await assert.rejects(readRescueObject(media,sd,{...obj,...patch}),error);
 }
 assert.equal(stub.mock.callCount(),0);
});
test("never returns a partial catalog on truncation, extra entries or wrong prefix",async t=>{
 let result:unknown;
 t.mock.method(sdk,"send",async()=>result);
 for(const patch of [{IsTruncated:true},{Contents:[entry,entry]},{Contents:[{...entry,Key:"wrong/"+obj.name}]},
  {Contents:[{...entry,ETag:"*"}]},{Contents:Array(126).fill(entry)},{KeyCount:2}]){
  result={...ok,IsTruncated:false,Contents:[entry],...patch};
  await assert.rejects(listRescueObjects(media,sd),error);
 }
});
test("checks the exact conditional request and rejects a mismatched hash, length, etag or response",async t=>{
 let patch:Record<string,unknown>={};
 t.mock.method(sdk,"send",async(cmd:unknown)=>{
  assert.ok(cmd instanceof GetObjectCommand);
  assert.deepEqual(cmd.input,{Bucket:media.bucket,Key:entry.Key,IfMatch:entry.ETag});
  return {...ok,ContentLength:obj.size,ContentType:"video/mp4",ETag:obj.etag,
   Body:Readable.from([bytes.subarray(0,2),bytes.subarray(2)]),...patch};
 });
 assert.deepEqual(await readRescueObject(media,sd,obj),new Uint8Array(bytes));
 for(patch of [{Body:Readable.from([Buffer.alloc(obj.size)])},{Body:Readable.from([bytes.subarray(1)])},
  {Body:Readable.from([bytes,bytes])},{ContentLength:1},{ETag:'"other"'},{ContentRange:"bytes 0-6/7"},
  {ContentType:"text/html"},{ContentEncoding:"gzip"},{DeleteMarker:true},{$metadata:{httpStatusCode:206}}]){
  await assert.rejects(readRescueObject(media,sd,obj),error);
 }
});

test("coalesce browser probes for a verified fragment, never permissions, principals or failed fetches",async t=>{
 const get=verifiedFragmentSlot();
 let fail=true;
 const stub=t.mock.method(sdk,"send",async()=>{
  if(fail)throw Error("fixture");
  return {...ok,ContentLength:obj.size,ContentType:"video/mp4",ETag:obj.etag,Body:Readable.from([bytes])};
 });
 const read=(user:string,until=Date.now()+90000)=>get(media,sd,user,obj,until);
 await assert.rejects(read("one"),error);
 fail=false;
 const [a,b]=await Promise.all([read("one"),read("one")]);
 assert.deepEqual(a,b);
 await read("one");
 assert.equal(stub.mock.callCount(),2);
 await assert.rejects(read("one",Date.now()-1000),error);
 await read("two");
 await read("one");
 assert.equal(stub.mock.callCount(),4);
});

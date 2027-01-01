import test from "node:test";
import assert from "node:assert/strict";
import {rescueRange,rescueResponse} from "../src/pdv-legal/rubi-rescue-range";
const request=(range?:string,init:RequestInit={})=>new Request("https://example.invalid/private",{
 headers:range?{Range:range}:{},...init});
const file=new Uint8Array(131073);
file[0]=42;file[file.length-1]=9;
const respond=(req:Request,data:Uint8Array|null=file,until=Date.now()+5000)=>
 rescueResponse(req,file.length,rescueRange(req,file.length),data,until);

test("GET streams 64 KiB chunks under private same-origin headers, HEAD has no body",async()=>{
 const r=respond(request());
 assert.equal(r.status,200);assert.equal(r.headers.get("Content-Length"),String(file.length));
 assert.match(r.headers.get("Cache-Control")! ,/private, no-store/);
 assert.equal(r.headers.get("Cross-Origin-Resource-Policy"),"same-origin");
 assert.equal(r.headers.get("ETag"),null);assert.equal(r.headers.get("Content-Range"),null);
 const reader=r.body!.getReader();
 for(const n of [65536,65536,1])assert.equal((await reader.read()).value?.length,n);
 assert.equal((await reader.read()).done,true);
 const head=respond(request("bytes=0-1",{method:"HEAD"}),null);
 assert.equal(head.status,200);assert.equal(head.body,null);assert.equal(head.headers.get("Content-Length"),String(file.length));
});
test("browser seeks, suffixes and open ranges expose only the requested slice, including across the 2 MiB boundary",async()=>{
 const max=2*1024*1024,n=max+100;
 assert.deepEqual(rescueRange(request("bytes=0-"),n),{a:0,b:n,status:206});
 assert.deepEqual(rescueRange(request("bytes=10-99999999"),n),{a:10,b:n,status:206});
 assert.deepEqual(rescueRange(request("bytes=-99999999"),n),{a:0,b:n,status:206});
 for(const [value,a,b] of [["bytes=0-1",0,2],["bytes=-2",file.length-2,file.length],
  ["bytes=131072-",131072,file.length],["bytes=131072-131100",131072,file.length]] as const){
  const r=respond(request(value));
  assert.equal(r.status,206);assert.equal(r.headers.get("Content-Range"),"bytes "+a+"-"+(b-1)+"/"+file.length);
  assert.equal(r.headers.get("Content-Length"),String(b-a));
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()),file.slice(a,b));
 }
});
test("invalid single or multi range returns 416 without a media body",()=>{
 for(const range of ["bytes=-","bytes=-0","bytes=20-10","bytes=0-1,3-4","bytes=131073-","bogus","bytes=1-2.5"]){
  const r=respond(request(range),null);
  assert.equal(r.status,416);assert.equal(r.body,null);assert.equal(r.headers.get("Content-Range"),"bytes */"+file.length);
 }
});
test("wrong file length, expired authority, cross-origin access and forged bounds release no bytes",()=>{
 const req=request("bytes=0-1");
 for(const r of [respond(req,null),respond(req,file.slice(1)),respond(req,file,Date.now()-1),
  respond(request(undefined,{headers:{"Sec-Fetch-Site":"cross-site"}})),
  rescueResponse(req,file.length,{a:0,b:3,status:206},file,Date.now()+5000)]){
  assert.equal(r.status,404);assert.equal(r.body,null);
 }
});
test("revocation interrupts even a slow reader between chunks",async()=>{
 const controller=new AbortController();
 const reader=respond(request(undefined,{signal:controller.signal})).body!.getReader();
 assert.equal((await reader.read()).value?.length,65536);
 controller.abort();
 await assert.rejects(reader.read(),/rubi_rescue_unavailable/);
});

test("a single open stream reaches the end of a large recording without a second request",async()=>{
 const req=request("bytes=0-");
 const n=5*1024*1024+101;
 const data=new Uint8Array(n);
 data[n-1]=239;
 const r=rescueResponse(req,n,rescueRange(req,n),data,Date.now()+10000);
 assert.equal(r.headers.get("Content-Range"),"bytes 0-"+(n-1)+"/"+n);
 const bytes=new Uint8Array(await r.arrayBuffer());
 assert.equal(bytes.length,n);
 assert.equal(bytes[n-1],239);
});

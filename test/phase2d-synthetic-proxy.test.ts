import test from "node:test";
import assert from "node:assert/strict";
import {NextRequest} from "next/server";
import {proxy} from "../proxy";

test("2D synthetic proxy: exact production hostname, POST and no query only",async()=>{
 const path="/api/internal/phase2d-s3-conditional";
 const allowed=await proxy(new NextRequest("https://monitoria.cam"+path,{method:"POST"}));
 assert.equal(allowed.headers.get("x-middleware-next"),"1");
 for(const [url,method] of [
  ["https://monitoria.cam"+path,"GET"],
  ["https://monitoria.cam"+path,"PUT"],
  ["https://monitoria.cam"+path+"?key=real","POST"],
  ["https://vip.monitoria.cam"+path,"POST"],
  ["https://monitoria-preview.vercel.app"+path,"POST"],
 ] as const){
  const r=await proxy(new NextRequest(url,{method}));
  assert.equal(r.status,404);assert.equal(r.headers.get("Cache-Control"),"no-store");
 }
});


test("2D real shadow proxy: literal route only on HTTPS canonical host with POST and no query",async()=>{
 const path="/api/internal/pdv/phase2d-shadow";
 const allowed=await proxy(new NextRequest("https://monitoria.cam"+path,{method:"POST"}));
 assert.equal(allowed.headers.get("x-middleware-next"),"1");
 for(const [url,method] of [["http://monitoria.cam"+path,"POST"],["https://monitoria.cam"+path,"GET"],["https://monitoria.cam"+path+"?job=real","POST"],["https://vip.monitoria.cam"+path,"POST"],["https://monitoria-preview.vercel.app"+path,"POST"]] as const){
  const r=await proxy(new NextRequest(url,{method}));assert.equal(r.status,404);assert.equal(r.headers.get("Cache-Control"),"no-store");
 }
});

test("production gallery signed route: only POST on canonical HTTPS hostname",async()=>{
 const path="/api/internal/pdv/phase2d-gallery";
 assert.equal((await proxy(new NextRequest("https://monitoria.cam"+path,{method:"POST"}))).headers.get("x-middleware-next"),"1");
 for(const [url,method] of [["http://monitoria.cam"+path,"POST"],["https://monitoria.cam"+path,"GET"],["https://monitoria.cam"+path+"?job=real","POST"],["https://vip.monitoria.cam"+path,"POST"]] as const){
  const r=await proxy(new NextRequest(url,{method}));assert.equal(r.status,404);assert.equal(r.headers.get("Cache-Control"),"no-store");
 }
});

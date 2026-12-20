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

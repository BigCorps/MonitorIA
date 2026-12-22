import test from "node:test";
import assert from "node:assert/strict";
import {inputSize,measured,identifyStation,outcome} from "../src/lib/origin-meter-5a";
test("5A distinguishes unknown from empty without consuming the request",async()=>{
 const get=new Request("https://example.org/");
 const post=new Request(get.url,{method:"POST",body:"abc"});
 assert.equal(inputSize(get),0); assert.equal(inputSize(post),-1);
 post.headers.set("content-length","3");
 assert.equal(inputSize(post),3); assert.equal(post.bodyUsed,false);
 const reply=new Response("ok");
 assert.equal(await measured(0,post,async()=>reply),reply);
 await assert.rejects(measured(0,post,async()=>{throw Error("original");}),/original/);
});

test("5A keeps duplicate acknowledgements and fiscal refusals intact",async()=>{
 for(const [status,code] of [[202,2],[503,3],[404,6],[409,9]] as const){
  const req=new Request("https://example.org/",{method:"POST",body:"abc"});
  identifyStation(req,"00000000-0000-4000-8000-000000000001");
  const response=Response.json({ok:status===202},{status});
  assert.equal(outcome(req,code,response),response);
  assert.equal(response.status,status);
  assert.equal(response.bodyUsed,false);
  assert.equal(req.bodyUsed,false);
 }
});

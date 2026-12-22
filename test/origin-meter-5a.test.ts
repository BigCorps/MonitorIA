import test from "node:test";
import assert from "node:assert/strict";
import {inputSize,measured} from "../src/lib/origin-meter-5a";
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

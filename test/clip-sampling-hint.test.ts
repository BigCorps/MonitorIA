import test from "node:test";
import assert from "node:assert/strict";
import {clipSamplingHint as hint} from "../src/pdv-legal/clip-sampling-hint";
test("MP4 hint requires compatible Agent, owner and fresh local claim",async()=>{
 let calls=0;
 const yes=async()=>{calls++;return true;};
 for(const args of [[null,true,false,0],["1",false,false,0],["1",true,true,0],["1",false,true,1]] as const){
  const [cap,c,w,n]=args;
  assert.deepEqual(await hint(cap,c,w,n,yes,1000),{});
 }
 assert.deepEqual(await hint("1",false,true,0,yes,10),{});
 assert.deepEqual(await hint("1",true,false,0,yes,1000),{sampleFromMp4:"worker"});
 assert.equal(calls,0);
 assert.deepEqual(await hint("1",false,true,0,yes,1000),{sampleFromMp4:"server"});
 assert.deepEqual(await hint("1",false,true,0,async()=>false,1000),{});
 assert.deepEqual(await hint("1",false,true,0,async()=>{throw Error()},1000),{});
});

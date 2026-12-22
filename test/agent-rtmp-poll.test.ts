import test from "node:test";
import assert from "node:assert/strict";
import {rtmpQueueEmpty} from "../src/lib/agent-rtmp-poll";
test("skip RTMP work only on a successful empty poll, never cache it",async()=>{
 const rows:{state:string}[]=[];
 const probe=async()=>({error:null,data:rows});
 assert.equal(await rtmpQueueEmpty(probe),true);
 for(const state of ["revoke","confirm","waiting","pending","ready"]){
  rows[0]={state};
  assert.equal(await rtmpQueueEmpty(probe),false);
 }
 assert.equal(await rtmpQueueEmpty(async()=>({data:[],error:{}})),false);
 assert.equal(await rtmpQueueEmpty(async()=>({data:null,error:null})),false);
 assert.equal(await rtmpQueueEmpty(async()=>{throw Error()}),false);
});

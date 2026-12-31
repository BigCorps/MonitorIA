import test from "node:test";
import assert from "node:assert/strict";
import {collectPeriodCardMedia} from "../src/pdv-legal/rubi-period-card-lookup.ts";
const rows=[{id:"1"},{id:"2"},{id:"3"},{id:"4"},{id:"5"}];
test("missing and failed associations do not hide signed pairs in the same page",async()=>{
 const m=await collectPeriodCardMedia(rows,new AbortController().signal,async row=>{
  if(row.id==="2")throw Error("unavailable");
  return row.id==="3"?null:row.id;
 },async()=>true);
 assert.deepEqual([...m.keys()],["1","4","5"]);
});
test("deadline keeps results completed before timeout, requires fresh authorization",async()=>{
 const controller=new AbortController();let authorized=0;
 const m=await collectPeriodCardMedia(rows,controller.signal,async row=>{
  if(row.id==="2"){await new Promise(r=>setTimeout(r,5));controller.abort();}
  if(row.id!=="1")await new Promise(r=>setTimeout(r,10));
  return row.id;
 },async()=>{authorized++;return true;});
 assert.deepEqual([...m.keys()],["1"]);assert.equal(authorized,1);
});
test("revocation and maximum page scope still fail closed",async()=>{
 const signal=new AbortController().signal;
 assert.equal((await collectPeriodCardMedia(rows,signal,async row=>row.id,async()=>false)).size,0);
 assert.equal((await collectPeriodCardMedia(rows,signal,async row=>row.id,async()=>{throw Error("denied");})).size,0);
 assert.equal((await collectPeriodCardMedia(Array.from({length:21},(_,i)=>({id:String(i)})),signal,async row=>row.id,async()=>true)).size,0);
});

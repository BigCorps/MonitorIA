import test from "node:test";
import assert from "node:assert/strict";
import {mapTemporalFramesBounded} from "../src/pdv-legal/temporal-bounded-frames";

test("64 authenticated frames retain original order under at most six simultaneous workers",async()=>{
 let active=0,peak=0,processed=0;
 const items=Array.from({length:64},(_,i)=>i);
 const result=await mapTemporalFramesBounded(items,6,new AbortController().signal,async(i)=>{
  active++;peak=Math.max(peak,active);
  await new Promise(resolve=>setTimeout(resolve,(i%7)*2));
  processed++;active--;
  return `frame-${i}`;
 });
 assert.equal(peak,6);
 assert.equal(processed,64);
 assert.deepEqual(result,items.map(i=>`frame-${i}`));
});

test("invalid limit, size, or cancellation fails closed before work",async()=>{
 let called=0;
 const worker=async()=>{called++;return 1;};
 for(const [size,workers] of [[65,6],[1,6],[2,0],[2,9]]){
  await assert.rejects(mapTemporalFramesBounded(Array.from({length:size},()=>0),workers,new AbortController().signal,worker));
 }
 await assert.rejects(mapTemporalFramesBounded([0,1],6,AbortSignal.abort(),worker));
 assert.equal(called,0);
});

test("one corrupt frame cancels future downloads and never returns a partial sequence",async()=>{
 const controller=new AbortController();
 let started=0;
 await assert.rejects(mapTemporalFramesBounded(Array.from({length:64},(_,i)=>i),4,controller.signal,async(i,_index,signal)=>{
  started++;
  if(i===0)throw new Error("digest mismatch");
  await new Promise(resolve=>setTimeout(resolve,4));
  if(signal.aborted)throw new Error("cancelled");
  return i;
 }),/digest mismatch/);
 assert.ok(started<=4,"no additional private downloads started after fatal error");
});

test("parent deadline prevents any further private work",async()=>{
 const controller=new AbortController();let started=0;
 await assert.rejects(mapTemporalFramesBounded(Array.from({length:30},(_,i)=>i),4,controller.signal,async(i,_index,signal)=>{
  started++;
  if(i===0)controller.abort();
  if(signal.aborted)throw new Error("deadline");
  return i;
 }));
 assert.ok(started<=4);
});

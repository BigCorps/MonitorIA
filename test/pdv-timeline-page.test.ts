import test from "node:test";
import assert from "node:assert/strict";
import {mergePdvTimelinePage} from "../src/pdv-legal/monitoring-timeline";
import type {PdvMonitoringSale} from "../src/pdv-legal/monitoring-sales";
const at=(n:number)=>new Date(1796328000000+n*1000).toISOString();
const e=(id:string,n:number)=>({id,cameraId:"camera",startedAt:at(n)});
const s=(key:string,n:number)=>({key,receivedAt:at(n),cameraId:"camera"} as PdvMonitoringSale);
test("twenty total and independent streams advance without losing ties or older sales",()=>{
 const events=Array.from({length:35},(_,i)=>e("e"+i,100-i*2));
 const sales=Array.from({length:45},(_,i)=>s("s"+i,99-i));
 let eo=0,so=0;const seen:string[]=[];
 for(let i=0;i<10&&(eo<events.length||so<sales.length);i++){
  const page=mergePdvTimelinePage(events.slice(eo,eo+20),sales.slice(so,so+20));
  assert.ok(page.length<=20);
  eo+=page.filter(x=>x.kind==="event").length;so+=page.filter(x=>x.kind==="sale").length;
  seen.push(...page.map(x=>x.key));
 }
 assert.equal(seen.length,80);assert.equal(new Set(seen).size,80);
 const tied=mergePdvTimelinePage([e("z",2),e("a",2)],[s("z-sale",2),s("a-sale",2)],3);
 assert.deepEqual(tied.map(x=>x.key),["z","a","z-sale"]);
});
test("empty stream is not allowed to displace records from other stream",()=>{
 assert.equal(mergePdvTimelinePage([],Array.from({length:25},(_,i)=>s("s"+i,30-i))).length,20);
 assert.equal(mergePdvTimelinePage([e("only",1)],[]).length,1);
});

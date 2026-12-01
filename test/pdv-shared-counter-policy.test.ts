import test from "node:test";
import assert from "node:assert/strict";
import {overlapsSharedWindow,decideSharedCounter} from "../src/pdv-legal/shared-counter-policy";
import type {PdvTemporalSequence} from "../src/pdv-legal/temporal-sequence";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const start=Date.parse("2030-01-01T12:00:00Z"),end=start+60000,iso=(t:number)=>new Date(t).toISOString();
const s={organizationId:id(1),cameraId:id(2),sessionId:id(3),zoneId:id(4),branchId:"37766",terminalId:"8CFE728B0857",startedAt:iso(start),endedAt:iso(end)} as PdvTemporalSequence;
const config={enabled:true,effectiveFrom:iso(start-60000),zoneIds:[id(4),id(5)]};
test("concurrent, uncertain and unusually long receipts prevent shared counting",()=>{
 assert.equal(overlapsSharedWindow([{opened_at:iso(start-1000),received_at:iso(end+30000)}],start,end),true);
 assert.equal(overlapsSharedWindow([{opened_at:null,received_at:iso(end)}],start,end),true);
 assert.equal(overlapsSharedWindow([{opened_at:iso(start-22*60000),received_at:iso(end)}],start,end),true);
 assert.equal(overlapsSharedWindow([{opened_at:iso(end+120000),received_at:iso(end+180000)}],start,end),false);
 assert.equal(overlapsSharedWindow([],start,end),false);
});
test("opt-in and exact receipt required; overlap wins; insufficient coverage defers then falls back",async()=>{
 const old=process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON;
 process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON=JSON.stringify([{organizationId:s.organizationId,branchId:s.branchId,terminalIds:[s.terminalId,"FC77706E2048"]}]);
 let covered=true,other:unknown[]=[],unknown:unknown[]=[],partCount=1,bindings=2,reads=0;
 const admin={from(table:string){reads++;let nullCheck=false;
  const q={select:()=>q,eq:()=>q,gt:()=>q,gte:()=>q,lte:()=>q,in:()=>q,or:()=>q,is:()=>{nullCheck=true;return q;},limit:()=>q,abortSignal:()=>q,
   maybeSingle:async()=>({error:null,data:{id:s.sessionId,sale_id:"sale",zone_id:s.zoneId,part_count:partCount,estimated_start:false,status:"ready",requested_start_at:s.startedAt,requested_end_at:s.endedAt}}),
   then(resolve:(x:unknown)=>void){resolve({error:null,data:table==="pdv_legal_camera_bindings"?[{zone_id:s.zoneId,branch_code:s.branchId,terminal_id:s.terminalId},...(bindings===2?[{zone_id:id(5),branch_code:s.branchId,terminal_id:"FC77706E2048"}]:[])]:table==="camera_zones"?[{id:id(4),zone_type:"service"},{id:id(5),zone_type:"service"}]:nullCheck?unknown:other});}};
  return q;},rpc(){return {abortSignal:async()=>({error:null,data:covered})};}};
 const decide=(raw:unknown,now:number)=>decideSharedCounter(admin as never,s,id(8),raw,now);
 try{
  assert.equal((await decide(null,end)).kind,"individual");assert.equal(reads,0);
  assert.equal((await decide(config,end+1000)).kind,"defer");
  assert.deepEqual(await decide(config,end+22*60000),{kind:"shared",peerZoneId:id(5)});
  other=[{opened_at:iso(start),received_at:iso(end+60000)}];assert.equal((await decide(config,end+22*60000)).kind,"individual");other=[];
  covered=false;assert.equal((await decide(config,end+22*60000)).kind,"defer");
  assert.equal((await decide(config,end+26*60000)).kind,"individual");covered=true;
  unknown=[{sale_id:"unknown"}];assert.equal((await decide(config,end+22*60000)).kind,"individual");unknown=[];
  partCount=2;assert.equal((await decide(config,end+22*60000)).kind,"individual");partCount=1;
  bindings=1;assert.equal((await decide(config,end+22*60000)).kind,"individual");
 }finally{if(old===undefined)delete process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON;else process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON=old;}
});

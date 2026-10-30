import test from "node:test";
import assert from "node:assert/strict";
import {processPdvTemporalSession,reconcilePdvTemporalVisual,temporalVisualDigest,type TemporalSessionDependencies,type StoredTemporalVisual} from "../src/pdv-legal/temporal-session-executor";
import {normalizePdvLegalSale} from "../src/pdv-legal/contract";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const sequence={version:1,organizationId:id(1),cameraId:id(2),sessionId:id(3),zoneId:id(4),branchId:"37766",terminalId:"8CFE728B0857",startedAt:"2030-01-01T12:00:00Z",endedAt:"2030-01-01T12:00:01.250Z",clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:true,maximumGapMs:250},frames:[0,250,500,750,1000,1250].map((offsetMs,i)=>({evidenceId:id(i+10),sequence:i,offsetMs}))};
const observation={version:1 as const,sessionActivity:"checkout" as const,tracks:[{trackId:"a",confidence:.99,probableClass:"packaged_item" as const,movements:[{movement:"presented" as const,evidenceIds:[id(10),id(11)],confidence:.99},{movement:"bagged" as const,evidenceIds:[id(12),id(13)],confidence:.99}]}],uncertainties:[]};
function setup(){let stored:StoredTemporalVisual|null=null,leased=false,calls=0;const now=Date.parse("2030-01-01T13:00:00Z");
 const deps:TemporalSessionDependencies={enabled:true,now:()=>now,authorize:async()=>true,
 storage:{loadVisual:async()=>stored,claim:async()=>{if(leased)return null;leased=true;return {token:"fence",deadline:new Date(now+60000).toISOString()};},commitVisual:async(_s,_d,l,value)=>{if(l.token!=="fence")return false;stored=value;return true;},recordFailure:async()=>{}},
 resolveFrames:async s=>s.frames.map(f=>({evidenceId:f.evidenceId,dataUrl:"data:image/jpeg;base64,/9j/AA=="})),
 analyze:async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,5));return {status:"completed",result:observation,reason:null,usage:{status:"known",provider:"deepinfra",model:"test",responseId:"r1",inputTokens:100,outputTokens:10,cachedInputTokens:0,latencyMs:1,providerCalls:1,estimatedCostUsd:null}};}};
 return {deps,get calls(){return calls;}};
}
test("one durable claim permits one API call under concurrent session processing",async()=>{const c=setup();const result=await Promise.all([processPdvTemporalSession(sequence,c.deps),processPdvTemporalSession(sequence,c.deps)]);assert.equal(c.calls,1);assert.equal(result.filter(x=>x.status==="stored").length,1);assert.equal(result.filter(x=>x.status==="busy").length,1);const repeat=await processPdvTemporalSession(sequence,c.deps);assert.equal(repeat.status,"reused");assert.equal(c.calls,1);});
test("late sale/calibration reconciliation never invokes vision again",async()=>{const c=setup();const made=await processPdvTemporalSession(sequence,c.deps);assert.equal(made.status,"stored");if(made.status!=="stored")return;
 const calibrated={...sequence,clock:{status:"measured",offsetSeconds:0,uncertaintyMs:100}};assert.equal(temporalVisualDigest(calibrated),made.visual.digest);
 assert.equal(reconcilePdvTemporalVisual(made.visual,sequence,[],{unitsComparable:true,uniqueSessionForSale:true}).reason,"clock");
 assert.equal(reconcilePdvTemporalVisual(made.visual,calibrated,[],{unitsComparable:true,uniqueSessionForSale:true}).status,"waiting_sale");
 const sale=normalizePdvLegalSale({vendaId:1,lojaId:"37766",terminalId:sequence.terminalId,dtAbertura:sequence.startedAt,dtRecebimento:sequence.endedAt,valorTotal:5,formaPgtos:[{}],itens:[{quantidade:1}]});
 const result=reconcilePdvTemporalVisual(made.visual,calibrated,[sale],{unitsComparable:true,uniqueSessionForSale:true});assert.equal(result.status,"inconclusive");assert.equal(result.diagnostic?.status,"matched");assert.equal(c.calls,1);
});
test("OFF, revoked scope and substituted image references never call provider",async()=>{
 const off=setup();assert.equal((await processPdvTemporalSession(sequence,{...off.deps,enabled:false})).status,"off");assert.equal(off.calls,0);
 const denied=setup();assert.equal((await processPdvTemporalSession(sequence,{...denied.deps,authorize:async()=>false})).status,"denied");assert.equal(denied.calls,0);
 const altered=setup();assert.equal((await processPdvTemporalSession(sequence,{...altered.deps,resolveFrames:async()=>[]})).status,"unavailable");assert.equal(altered.calls,0);
});
test("expired or lost lease never commits provider output",async()=>{const c=setup();const deps={...c.deps,storage:{...c.deps.storage,commitVisual:async()=>false}};assert.equal((await processPdvTemporalSession(sequence,deps)).status,"lease_lost");assert.equal(c.calls,1);});

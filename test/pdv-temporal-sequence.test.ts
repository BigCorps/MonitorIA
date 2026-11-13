import test from "node:test";
import assert from "node:assert/strict";
import {pdvTemporalSequenceSchema,pdvTemporalObservationSchema,assessPdvTemporalObservation} from "../src/pdv-legal/temporal-sequence";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const sequence={version:1,organizationId:id(1),cameraId:id(2),sessionId:id(3),zoneId:id(4),branchId:"37766",terminalId:"8CFE728B0857",startedAt:"2026-10-28T12:00:00Z",endedAt:"2026-10-28T12:00:01Z",clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:true,maximumGapMs:250},frames:[0,250,500,750,1000].map((offsetMs,sequence)=>({evidenceId:id(10+sequence),offsetMs,sequence}))};
const observation={version:1,sessionActivity:"checkout",tracks:[{trackId:"a",confidence:.99,probableClass:"packaged_item",movements:[{movement:"presented",evidenceIds:[id(10),id(11)],confidence:.99},{movement:"bagged",evidenceIds:[id(13),id(14)],confidence:.99}]}],uncertainties:[]};
test("relative sequence can produce diagnostic count without certifying model or sale",()=>{
 assert.equal(pdvTemporalSequenceSchema.safeParse(sequence).success,true);
 const result=assessPdvTemporalObservation(sequence,observation);assert.equal(result.status,"inconclusive");assert.equal(result.reason,"model_not_homologated");assert.equal(result.diagnosticCount,1);
});
test("URLs, paths, receipts and duplicate/unordered evidence are rejected",()=>{
 for(const changed of [{...sequence,url:"https://private"},{...sequence,sales:[{}]},{...sequence,frames:sequence.frames.map(f=>({...f,filePath:"/private"}))},{...sequence,frames:[sequence.frames[0],sequence.frames[0]]},{...sequence,frames:[...sequence.frames].reverse()}])assert.equal(pdvTemporalSequenceSchema.safeParse(changed).success,false);
});
test("gaps cannot be hidden and incomplete sampling never claims a unit",()=>{
 assert.equal(pdvTemporalSequenceSchema.safeParse({...sequence,frames:sequence.frames.filter((_,i)=>i!==2)}).success,false);
 const result=assessPdvTemporalObservation({...sequence,coverage:{sessionComplete:false,maximumGapMs:250}},observation);assert.equal(result.reason,"coverage");assert.equal(result.diagnosticCount,null);
});
test("model cannot cite nonexistent/single/reversed temporal evidence or invent SKU",()=>{
 const track=observation.tracks[0]!;
 for(const evidenceIds of [[id(99),id(11)],[id(11)],[id(11),id(10)],[id(10),id(10)]])assert.equal(assessPdvTemporalObservation(sequence,{...observation,tracks:[{...track,movements:[{movement:"presented",evidenceIds,confidence:.99}]}]}).reason,"invalid_observation");
 assert.equal(assessPdvTemporalObservation(sequence,{...observation,tracks:[{...track,sku:"123"}]}).reason,"invalid_observation");
});
test("stationary item on counter is evidence of presence, not proof of a fiscal crossing",()=>{
 const raw={...observation,tracks:[
  {trackId:"counter-stationary",confidence:.95,probableClass:"packaged_item",
   movements:[{movement:"on_counter",evidenceIds:[id(10),id(12)],confidence:.93}]},
 ]};
 assert.equal(pdvTemporalObservationSchema.safeParse(raw).success,true);
 const assessed=assessPdvTemporalObservation(sequence,raw);
 assert.equal(assessed.status,"inconclusive");
 assert.equal(assessed.diagnosticCount,null);
 assert.deepEqual(assessed.samples,[]);
 assert.equal(pdvTemporalObservationSchema.safeParse({...raw,tracks:[
  {...raw.tracks[0],movements:[{movement:"on_counter",evidenceIds:[id(10)],confidence:.95}]},
 ]}).success,false);
});

test("occlusion, unknown objects and low confidence remain inconclusive",()=>{
 assert.equal(assessPdvTemporalObservation(sequence,{...observation,uncertainties:["occlusion"]}).diagnosticCount,null);
 assert.equal(assessPdvTemporalObservation(sequence,{...observation,tracks:[{...observation.tracks[0],probableClass:"other_object"}]}).diagnosticCount,null);
 assert.equal(assessPdvTemporalObservation(sequence,{...observation,tracks:[{...observation.tracks[0],confidence:.5}]}).diagnosticCount,null);
});

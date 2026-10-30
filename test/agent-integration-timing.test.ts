import test from "node:test";
import assert from "node:assert/strict";
import {assessIntegrationTiming,type IntegrationTimingProvenanceV1,type TimingExpectation} from "../agent/src/integrations/timing-provenance";
const id="00000000-0000-4000-8000-000000000001",hash="a".repeat(64);
const expected:TimingExpectation={mediaSha256:hash,runId:id,outputStartPtsMs:0,outputEndPtsMs:1000,maxUncertaintyMs:100,maxMappingGapMs:250};
const input:IntegrationTimingProvenanceV1={version:1,mediaSha256:hash,runId:id,anchor:{sourcePtsMs:5000,measuredUtc:"2026-10-27T12:00:00Z",measurementUncertaintyMs:20,maxDriftPpm:100,calibrationId:id,validUntilUtc:"2026-10-27T13:00:00Z",origin:"measured_calibrated_clock"},mapping:[0,250,500,750,1000].map(v=>({sourcePtsMs:5000+v,outputPtsMs:v})),gaps:[],discontinuities:[]};
const reason=(raw:unknown,scope=expected)=>{const r=assessIntegrationTiming(raw,scope);return r.status==="inconclusive"?r.reason:r.status;};
test("measured anchor plus source/output mapping derives bounded absolute times",()=>{
 const result=assessIntegrationTiming(input,expected);assert.equal(result.status,"timed");
 if(result.status==="timed"){assert.equal(result.startedAt,"2026-10-27T12:00:00.000Z");assert.equal(result.endedAt,"2026-10-27T12:00:01.000Z");assert.equal(result.uncertaintyMs,23);}
});
test("missing anchors/mapping and file/request timestamps never establish provenance",()=>{
 assert.equal(reason({...input,anchor:null}),"missing_anchor");assert.equal(reason({...input,mapping:[]}),"missing_mapping");
 assert.equal(reason({...input,mtime:"2026-10-27T12:00:00Z"}),"invalid");
 assert.equal(reason({...input,requestedStartedAt:"2026-10-27T12:00:00Z"}),"invalid");
 assert.equal(reason({...input,anchor:{...input.anchor,origin:"file_mtime"}}),"invalid");
});
test("media/run mismatch, missing coverage, gaps and discontinuities are inconclusive",()=>{
 assert.equal(reason({...input,mediaSha256:"b".repeat(64)}),"scope");assert.equal(reason({...input,runId:"00000000-0000-4000-8000-000000000002"}),"scope");
 assert.equal(reason({...input,mapping:input.mapping.slice(1)}),"coverage");
 assert.equal(reason({...input,mapping:input.mapping.filter((_,i)=>i!==2)}),"gap");
 assert.equal(reason({...input,gaps:[{sourceFromMs:5400,sourceToMs:5500}]}),"gap");
 assert.equal(reason({...input,discontinuities:[{sourcePtsMs:5500,reason:"restart"}]}),"discontinuity");
});
test("drift, excessive uncertainty, expired calibration and reordered PTS fail closed",()=>{
 assert.equal(reason({...input,mapping:input.mapping.map((p,i)=>({...p,sourcePtsMs:p.sourcePtsMs+i*20}))}),"drift");
 assert.equal(reason({...input,anchor:{...input.anchor,measurementUncertaintyMs:100}}),"uncertainty");
 assert.equal(reason({...input,anchor:{...input.anchor,validUntilUtc:"2026-10-27T12:00:00Z"}}),"calibration_window");
 assert.equal(reason({...input,mapping:[...input.mapping].reverse()}),"invalid");
 assert.equal(reason({...input,anchor:{...input.anchor,measuredUtc:"2026-10-27T12:00:00"}}),"invalid");
 assert.equal(reason({...input,anchor:{...input.anchor,maxDriftPpm:201}}),"invalid");
});

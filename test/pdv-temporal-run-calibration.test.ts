import test from "node:test";
import assert from "node:assert/strict";
import {buildRunCalibrationCandidate,deriveRunTimingProof} from "../src/pdv-legal/temporal-run-calibration";
import {validateTemporalSourceProvenance} from "../src/pdv-legal/temporal-provenance";
import {parseTemporalZone} from "../src/pdv-legal/temporal-zone";
import {verifiedTemporalClock} from "../src/pdv-legal/temporal-reconciliation";
import {pdvTemporalSequenceSchema} from "../src/pdv-legal/temporal-sequence";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const zone=parseTemporalZone(id(4),id(3),[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}]);
const start=Date.parse("2026-10-28T12:00:00Z"),now=start+60000;
function sample(session=5,basePts=5000){
 const sequence={version:1,organizationId:id(1),cameraId:id(2),sessionId:id(session),zoneId:id(3),branchId:"37766",terminalId:"8CFE728B0857",startedAt:new Date(start).toISOString(),endedAt:new Date(start+10000).toISOString(),clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:false,maximumGapMs:10000},frames:[{evidenceId:id(session+10),sequence:0,offsetMs:0},{evidenceId:id(session+11),sequence:1,offsetMs:10000}]};
 const frames=sequence.frames.map(f=>({evidenceId:f.evidenceId,sha256:"a".repeat(64)}));
 const provenance={version:1,runId:id(6),source:"observed_segment_pts",sourceManifestDigest:"b".repeat(64),maximumSourceGapMs:100,frames:frames.map((f,i)=>({...f,sourcePtsMs:basePts+i*10000}))};
 return {sequence,frames,provenance};
}
function candidate(){const data=sample();return buildRunCalibrationCandidate({cameraId:id(2),measurements:data.frames.map((f,i)=>({sessionId:id(5),evidenceId:f.evidenceId,observedUtc:new Date(start+i*10000).toISOString(),uncertaintyMs:10})),measurementReference:"independent-clock-reference",clockReference:"measured-pdv-clock",clockOffsetSeconds:2,clockUncertaintyMs:20,maxDriftPpm:100,direction:"left-to-right"},id(1),id(7),[{sessionId:id(5),agentId:id(8),...data,expiresAt:new Date(now+86400000).toISOString()}],zone,now);}
test("synthetic independently measured run anchor derives immutable JPEG times without approving coverage or units",()=>{
 const draft=candidate();assert.equal(draft.approved,false);assert.equal(draft.approval_reference,null);
 const calibration={...draft,id:id(9),approved:true,approval_reference:"pilot-review",run_approved_by:id(10)};
 const data=sample(30,25000),input={...data,agentId:id(8),calibration,zoneContext:zone.context,now};
 const proof=deriveRunTimingProof(input);assert.equal(proof.first_frame_at,new Date(start+20000).toISOString());
 assert.equal(proof.session_complete_verified,false);assert.equal(proof.units_comparable,false);
 assert.deepEqual(deriveRunTimingProof(input),proof);
 const checked=verifiedTemporalClock(pdvTemporalSequenceSchema.parse(data.sequence),data.frames,{proof,calibration},zone.context,now);
 assert.ok(checked);assert.equal(checked.sequence.clock.status,"measured");assert.equal(checked.sequence.coverage.sessionComplete,false);
 assert.throws(()=>deriveRunTimingProof({...input,calibration:{...calibration,approved:false}}));
 assert.throws(()=>deriveRunTimingProof({...input,calibration:{...calibration,revoked_at:new Date(now).toISOString()}}));
 assert.throws(()=>deriveRunTimingProof({...input,provenance:{...data.provenance,runId:id(100)}}));
 assert.throws(()=>deriveRunTimingProof({...input,calibration:{...calibration,run_anchor_pts_ms:123}}));
});
test("changed JPEGs, relative times, source gaps and caller UTC cannot become provenance",()=>{
 const data=sample();
 assert.throws(()=>validateTemporalSourceProvenance({...data.provenance,approved:true},data.sequence,data.frames));
 assert.throws(()=>validateTemporalSourceProvenance({...data.provenance,observedUtc:new Date(now).toISOString()},data.sequence,data.frames));
 assert.throws(()=>validateTemporalSourceProvenance({...data.provenance,maximumSourceGapMs:501},data.sequence,data.frames));
 assert.throws(()=>validateTemporalSourceProvenance(data.provenance,data.sequence,data.frames.map(f=>({...f,sha256:"c".repeat(64)}))));
 assert.throws(()=>validateTemporalSourceProvenance({...data.provenance,frames:data.provenance.frames.map((f,i)=>({...f,sourcePtsMs:f.sourcePtsMs+(i?20:0)}))},data.sequence,data.frames));
});
test("run validity and drift budget reject extrapolation, foreign agent and edited zone",()=>{
 const calibration={...candidate(),id:id(9),approved:true,approval_reference:"pilot-review",run_approved_by:id(10)};
 const data=sample(30,25000),input={...data,agentId:id(8),calibration,zoneContext:zone.context,now};
 assert.throws(()=>deriveRunTimingProof({...input,now:Date.parse(calibration.run_valid_until)+1}));
 assert.throws(()=>deriveRunTimingProof({...input,agentId:id(99)}));
 assert.throws(()=>deriveRunTimingProof({...input,zoneContext:{...zone.context,polygonHash:"c".repeat(64)}}));
 assert.throws(()=>deriveRunTimingProof({...input,calibration:{...calibration,uncertainty_ms:999}}));
});

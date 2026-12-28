// PR115 negative cross-zone proofs for the Dreams one-camera/two-terminal case
// (LIFE 8CFE728B0857 / IDEAL FC77706E2048). Synthetic only; no behavior change.
// A movement or presence in the neighboring zone must never produce a candidate
// sale, quantity or difference for the other terminal.
import test from "node:test";
import assert from "node:assert/strict";
import {computeCurrentTemporalReconciliation,temporalReconciliationResultSchema,type TemporalReconciliationContext} from "../src/pdv-legal/temporal-reconciliation";
import {temporalVisualDigest} from "../src/pdv-legal/temporal-session-executor";
import {parseTemporalZone} from "../src/pdv-legal/temporal-zone";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const LIFE="8CFE728B0857",IDEAL="FC77706E2048";
const now=Date.parse("2026-10-28T12:00:10Z");
const left=[{x:0,y:0},{x:.44,y:0},{x:.44,y:1},{x:0,y:1}],right=[{x:.56,y:0},{x:1,y:0},{x:1,y:1},{x:.56,y:1}];
type Track={trackId:string;confidence:number;probableClass:string;movements:{movement:string;confidence:number;evidenceIds:string[]}[]};
const bottle=(trackId:string,confidence=.99):Track=>({trackId,confidence,probableClass:"packaged_item",movements:[{movement:"presented",confidence,evidenceIds:[id(10),id(11)]},{movement:"bagged",confidence,evidenceIds:[id(12),id(13)]}]});
/** Fully calibrated session for one zone/terminal, which in isolation produces a
 * (non-homologated) diagnostic candidate. Each negative case changes one input. */
function session(o:{session:number;zone:number;terminal:string;polygon:typeof left;gapMs?:number;tracks?:Track[];uncertainties?:string[]}){
 const zone=parseTemporalZone(id(9),id(o.zone),o.polygon);
 const sequence={version:1 as const,organizationId:id(1),cameraId:id(2),sessionId:id(o.session),zoneId:id(o.zone),branchId:"37766",terminalId:o.terminal,startedAt:"2030-01-01T12:00:00Z",endedAt:"2030-01-01T12:00:01.500Z",clock:{status:"unverified" as const,offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:true,maximumGapMs:o.gapMs??500},frames:[0,500,1000,1500].map((offsetMs,i)=>({evidenceId:id(i+10),sequence:i,offsetMs}))};
 const digest=temporalVisualDigest(sequence),frames=sequence.frames.map(f=>({evidenceId:f.evidenceId,sha256:"a".repeat(64)}));
 const calibration={id:id(o.session+100),organization_id:id(1),camera_id:id(2),zone_id:id(o.zone),profile_id:id(9),zone_polygon:o.polygon,branch_code:"37766",terminal_id:o.terminal,measured_at:"2026-10-28T12:00:00Z",clock_offset_seconds:0,uncertainty_ms:50,approved:true,approval_reference:"test-only:measured",revoked_at:null};
 const proof={id:id(o.session+200),organization_id:id(1),session_id:id(o.session),digest,calibration_id:calibration.id,zone_context:zone.context,first_frame_at:"2026-10-28T12:00:00Z",frame_timings:frames.map((f,i)=>({...f,capturedAt:new Date(Date.parse("2026-10-28T12:00:00Z")+i*500).toISOString()})),uncertainty_ms:50,source:"observed_calibrated_pts",approved:true,approval_reference:"test-only:verified-pts",revoked_at:null,session_complete_verified:true,coverage_reference:"test-only:complete",units_comparable:true,units_reference:"test-only:unit-catalog"};
 const visual={version:1,digest,sequence,zoneContext:zone.context,analysis:{status:"completed",reason:null,result:{version:1,sessionActivity:"checkout",tracks:o.tracks??[bottle("one")],uncertainties:o.uncertainties??[]},usage:{status:"known",provider:"deepinfra",model:"test",responseId:"r",inputTokens:20,cachedInputTokens:0,outputTokens:30,latencyMs:10,providerCalls:1,estimatedCostUsd:.01}}};
 const context:TemporalReconciliationContext={version:1,sessionId:id(o.session),visualDigest:digest,sequence,frames,visual,timing:{proof,calibration},zone:{profileId:id(9),zoneId:id(o.zone),polygon:o.polygon},peers:[],sales:[]};
 return {sequence,frames,timing:{proof,calibration},context};
}
const sale=(terminal:string,saleId:string,units=1)=>({record:{sale_id:saleId,branch_code:"37766",terminal_id:terminal,opened_at:"2026-10-28T12:00:00Z",received_at:"2026-10-28T12:00:02Z",reversed_at:null,has_item_cancellation:false,is_reversed:false,has_payment_record:true,total_amount:10,cancelled_amount:0,registered_units:units,cancelled_units:0},items:[{sale_reference:"a",product_code:"sku-one",quantity:units,is_cancelled:false,moved_at:null,cancelled_at:null}]});
const lifeSession=(o:Partial<Parameters<typeof session>[0]>={})=>session({session:3,zone:4,terminal:LIFE,polygon:left,...o});
const ideal=()=>session({session:5,zone:6,terminal:IDEAL,polygon:right});
function assertNoQuantitativeVerdict(r:ReturnType<typeof computeCurrentTemporalReconciliation>,reason:string){
 assert.ok(temporalReconciliationResultSchema.safeParse(r).success);
 assert.equal(r.status,"inconclusive");assert.equal(r.reason,reason);
 assert.equal(r.candidateSaleKey,null);assert.equal(r.registeredUnits,null);assert.equal(r.observedUnits,null);assert.equal(r.difference,null);
}

test("control: same-terminal calibrated session is only a non-homologated diagnostic, never a divergence verdict",()=>{
 const s=lifeSession();s.context.sales=[sale(LIFE,"1610304020")];
 const r=computeCurrentTemporalReconciliation(s.context,now);
 assert.equal(r.status,"inconclusive");assert.equal(r.reason,"model_not_homologated");assert.match(r.candidateSaleKey??"",/1610304020/);
});
test("neighbor-terminal sale alone (IDEAL sale while movement is in the LIFE zone) never becomes a LIFE candidate",()=>{
 const s=lifeSession();s.context.sales=[sale(IDEAL,"1610302832")];
 assertNoQuantitativeVerdict(computeCurrentTemporalReconciliation(s.context,now),"invalid_context");
});
test("a mixed sale list containing the neighbor terminal cannot be used to pick the LIFE sale",()=>{
 const s=lifeSession();s.context.sales=[sale(LIFE,"1610304020"),sale(IDEAL,"1610302832")];
 assertNoQuantitativeVerdict(computeCurrentTemporalReconciliation(s.context,now),"invalid_context");
});
test("item appearing independently in both zones (overlapping IDEAL peer session) is ambiguous, not a transfer or duplicate count",()=>{
 const s=lifeSession(),peer=ideal();s.context.sales=[sale(LIFE,"1610304020")];
 s.context.peers=[{sequence:peer.sequence,frames:peer.frames,timing:peer.timing}];
 assertNoQuantitativeVerdict(computeCurrentTemporalReconciliation(s.context,now),"ambiguous");
 s.context.peers=[{sequence:peer.sequence,frames:peer.frames,timing:null}];
 assertNoQuantitativeVerdict(computeCurrentTemporalReconciliation(s.context,now),"ambiguous");
});
test("the IDEAL session evaluated symmetrically cannot claim the LIFE sale either",()=>{
 const s=ideal(),peer=lifeSession();s.context.sales=[sale(LIFE,"1610304020")];
 assertNoQuantitativeVerdict(computeCurrentTemporalReconciliation(s.context,now),"invalid_context");
 s.context.sales=[sale(IDEAL,"1610302832")];s.context.peers=[{sequence:peer.sequence,frames:peer.frames,timing:peer.timing}];
 assertNoQuantitativeVerdict(computeCurrentTemporalReconciliation(s.context,now),"ambiguous");
});
test("lost packets (selected gap above 500ms) keep the session inconclusive by coverage",()=>{
 const s=lifeSession({gapMs:1500});s.context.sales=[sale(LIFE,"1610304020")];
 assertNoQuantitativeVerdict(computeCurrentTemporalReconciliation(s.context,now),"coverage");
});
test("two distinct similar bottles against a one-unit sale stay a non-homologated diagnostic (never an approved difference)",()=>{
 const s=lifeSession({tracks:[bottle("bottle-a"),bottle("bottle-b")]});s.context.sales=[sale(LIFE,"1610304020")];
 const r=computeCurrentTemporalReconciliation(s.context,now);
 // Distinct tracks are reported as a diagnostic only; the status is still
 // inconclusive/model_not_homologated, never an approved fiscal difference.
 assert.equal(r.status,"inconclusive");assert.equal(r.reason,"model_not_homologated");assert.equal(r.observedUnits,2);assert.equal(r.registeredUnits,1);
});
test("temporary occlusion reported by the visual model is never turned into a confident count",()=>{
 const s=lifeSession({tracks:[bottle("occluded",.4)],uncertainties:["occlusion"]});s.context.sales=[sale(LIFE,"1610304020")];
 const r=computeCurrentTemporalReconciliation(s.context,now);
 assert.equal(r.status,"inconclusive");assert.notEqual(r.reason,"model_not_homologated",`occlusion must not reach the diagnostic path: ${JSON.stringify(r)}`);
 assert.equal(r.difference,null);
});

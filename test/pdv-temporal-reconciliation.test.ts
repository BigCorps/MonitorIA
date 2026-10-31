import test from "node:test";
import assert from "node:assert/strict";
import {computeCurrentTemporalReconciliation,verifiedTemporalClock,type TemporalReconciliationContext} from "../src/pdv-legal/temporal-reconciliation";
import {temporalVisualDigest} from "../src/pdv-legal/temporal-session-executor";
import {parseTemporalZone} from "../src/pdv-legal/temporal-zone";
import {recheckCurrentTemporalSession} from "../src/pdv-legal/temporal-reconciliation-runtime";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const now=Date.parse("2026-10-28T12:00:10Z"),polygon=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
const zone=parseTemporalZone(id(9),id(4),polygon);
function fixture(){
 const sequence={version:1 as const,organizationId:id(1),cameraId:id(2),sessionId:id(3),zoneId:id(4),branchId:"37766",terminalId:"8CFE728B0857",startedAt:"2030-01-01T12:00:00Z",endedAt:"2030-01-01T12:00:01.500Z",clock:{status:"unverified" as const,offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:true,maximumGapMs:500},frames:[0,500,1000,1500].map((offsetMs,i)=>({evidenceId:id(i+10),sequence:i,offsetMs}))};
 const digest=temporalVisualDigest(sequence),frames=sequence.frames.map(f=>({evidenceId:f.evidenceId,sha256:"a".repeat(64)}));
 const calibration={id:id(8),organization_id:id(1),camera_id:id(2),zone_id:id(4),profile_id:id(9),zone_polygon:polygon,branch_code:"37766",terminal_id:"8CFE728B0857",measured_at:"2026-10-28T12:00:00Z",clock_offset_seconds:0,uncertainty_ms:50,approved:true,approval_reference:"test-only:measured",revoked_at:null};
 const proof={id:id(7),organization_id:id(1),session_id:id(3),digest,calibration_id:id(8),zone_context:zone.context,first_frame_at:"2026-10-28T12:00:00Z",frame_timings:frames.map((f,i)=>({...f,capturedAt:new Date(Date.parse("2026-10-28T12:00:00Z")+i*500).toISOString()})),uncertainty_ms:50,source:"observed_calibrated_pts",approved:true,approval_reference:"test-only:verified-pts",revoked_at:null,session_complete_verified:true,coverage_reference:"test-only:complete",units_comparable:true,units_reference:"test-only:unit-catalog"};
 const visual={version:1,digest,sequence,zoneContext:zone.context,analysis:{status:"completed",reason:null,result:{version:1,sessionActivity:"checkout",tracks:[{trackId:"one",confidence:.99,probableClass:"packaged_item",movements:[{movement:"presented",confidence:.99,evidenceIds:[id(10),id(11)]},{movement:"bagged",confidence:.99,evidenceIds:[id(12),id(13)]}]}],uncertainties:[]},usage:{status:"known",provider:"deepinfra",model:"test",responseId:"r",inputTokens:20,cachedInputTokens:0,outputTokens:30,latencyMs:10,providerCalls:1,estimatedCostUsd:.01}}};
 const context:TemporalReconciliationContext={crossZone:{version:1,snapshot:"atomic",multipleBindings:false,peers:[],bindings:[{organizationId:id(1),cameraId:id(2),zoneId:id(4),branchId:"37766",terminalId:"8CFE728B0857",status:"draft"}]},version:1,sessionId:id(3),visualDigest:digest,sequence,frames,visual,timing:{proof,calibration},zone:{profileId:id(9),zoneId:id(4),polygon},peers:[],sales:[]};
 const sale={record:{sale_id:"one",branch_code:"37766",terminal_id:"8CFE728B0857",opened_at:"2026-10-28T12:00:00Z",received_at:"2026-10-28T12:00:02Z",reversed_at:null,has_item_cancellation:false,is_reversed:false,has_payment_record:true,total_amount:10,cancelled_amount:0,registered_units:1,cancelled_units:0},items:[{sale_reference:"a",product_code:"sku-one",quantity:1,is_cancelled:false,moved_at:null,cancelled_at:null}]};
 return {sequence,proof,calibration,context,sale};
}
test("late sale recheck reuses stored visual and never calls a provider",async()=>{
 const f=fixture();let commits=0;
 const rpc=async(name:string,args:Record<string,unknown>)=>name==="pdv_temporal_load_reconciliation_v2"?{error:null,data:{fingerprint:"a".repeat(32),context:f.context}}:{error:null,data:(commits++,true)};
 const run=()=>recheckCurrentTemporalSession({enabled:true,organizationId:id(1),sessionId:id(3),sequence:f.sequence,rpc,authorize:async()=>true,now:()=>now});
 const a=await run();assert.equal(a.status,"reconciled");if(a.status==="reconciled")assert.equal(a.result.status,"waiting_sale");
 f.context.sales=[f.sale];
 const b=await run();assert.equal(b.status,"reconciled");if(b.status==="reconciled"){assert.equal(b.result.status,"inconclusive");assert.equal(b.result.reason,"model_not_homologated");assert.equal(b.result.registeredUnits,1);assert.equal(b.result.observedUnits,1);}
 assert.equal(commits,2);
});
test("client measured flag, calibration alone, changed JPEG and partial coverage never associate",()=>{
 const f=fixture();f.context.sales=[f.sale];
 assert.equal(computeCurrentTemporalReconciliation({...f.context,timing:null},now).reason,"clock_unverified");
 assert.equal(computeCurrentTemporalReconciliation(f.context,now+86400000).reason,"clock_unverified");
 const shifted={...f.sequence,frames:f.sequence.frames.map((x,i)=>i?x:{...x,offsetMs:1})};
 assert.equal(verifiedTemporalClock(shifted,f.context.frames,{proof:{...f.proof,digest:temporalVisualDigest(shifted)},calibration:f.calibration},zone.context,now),null);
 assert.equal(verifiedTemporalClock(f.sequence,f.context.frames,{proof:{...f.proof,frame_timings:f.proof.frame_timings.map((x,i)=>i?x:{...x,sha256:"b".repeat(64)})},calibration:f.calibration},zone.context,now),null);
 const partial=computeCurrentTemporalReconciliation({...f.context,timing:{proof:{...f.proof,session_complete_verified:false},calibration:f.calibration}},now);
 assert.equal(partial.reason,"coverage");assert.equal(partial.candidateSaleKey,null);assert.equal(partial.partialTrackCount,1);assert.equal(partial.citedMovementCount,2);
});
test("partial cancellation updates quantities; unfinished sale and integer weight remain inconclusive",()=>{
 const f=fixture();f.sale.record.has_item_cancellation=true;f.sale.record.cancelled_units=1;f.sale.items.push({...f.sale.items[0]!,sale_reference:"b",quantity:1,is_cancelled:true});f.context.sales=[f.sale];
 const partial=computeCurrentTemporalReconciliation(f.context,now);assert.equal(partial.registeredUnits,1);assert.equal(partial.difference,0);
 f.sale.record.is_reversed=true;assert.equal(computeCurrentTemporalReconciliation(f.context,now).reason,"sale_unfinished");
 f.sale.record.is_reversed=false;
 const weight=computeCurrentTemporalReconciliation({...f.context,timing:{proof:{...f.proof,units_comparable:false,units_reference:null},calibration:f.calibration}},now);
 assert.equal(weight.reason,"quantity_semantics");assert.equal(weight.registeredUnits,null);
});
test("foreign terminal and reverse ambiguity cannot assign one sale to two sessions",()=>{
 const f=fixture();f.context.sales=[f.sale];
 f.sale.record.terminal_id="000000000000";assert.equal(computeCurrentTemporalReconciliation(f.context,now).candidateSaleKey,null);f.sale.record.terminal_id="8CFE728B0857";
 const peerSequence={...f.sequence,sessionId:id(99)},peerProof={...f.proof,session_id:id(99),digest:temporalVisualDigest(peerSequence)};
 f.context.peers=[{sequence:peerSequence,frames:f.context.frames,timing:{proof:peerProof,calibration:f.calibration}}];
 assert.equal(computeCurrentTemporalReconciliation(f.context,now).reason,"ambiguous");
 f.context.peers=[{sequence:peerSequence,frames:f.context.frames,timing:null}];assert.equal(computeCurrentTemporalReconciliation(f.context,now).reason,"ambiguous");
});
test("OFF, revoked authorization and changed context never persist reconciliation",async()=>{
 const f=fixture();let calls=0;
 const rpc=async(name:string)=>{calls++;return {error:null,data:name==="pdv_temporal_load_reconciliation_v2"?{fingerprint:"a".repeat(32),context:f.context}:false};};
 const input={enabled:false,organizationId:id(1),sessionId:id(3),sequence:f.sequence,rpc,authorize:async()=>true,now:()=>now};
 assert.equal((await recheckCurrentTemporalSession(input)).status,"off");assert.equal(calls,0);
 assert.equal((await recheckCurrentTemporalSession({...input,enabled:true,authorize:async()=>false})).status,"denied");assert.equal(calls,0);
 assert.equal((await recheckCurrentTemporalSession({...input,enabled:true})).status,"changed");
});

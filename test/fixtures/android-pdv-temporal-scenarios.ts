import {temporalVisualDigest} from "../../src/pdv-legal/temporal-session-executor";
import {parseTemporalZone} from "../../src/pdv-legal/temporal-zone";
import type {TemporalReconciliationContext} from "../../src/pdv-legal/temporal-reconciliation";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
export const now=Date.parse("2026-10-28T12:00:10Z"),polygon=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
const zone=parseTemporalZone(id(9),id(4),polygon);
export function temporalFixture(){
 const sequence={version:1 as const,organizationId:id(1),cameraId:id(2),sessionId:id(3),zoneId:id(4),branchId:"37766",terminalId:"8CFE728B0857",startedAt:"2030-01-01T12:00:00Z",endedAt:"2030-01-01T12:00:01.500Z",clock:{status:"unverified" as const,offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:true,maximumGapMs:500},frames:[0,500,1000,1500].map((offsetMs,i)=>({evidenceId:id(i+10),sequence:i,offsetMs}))};
 const digest=temporalVisualDigest(sequence),frames=sequence.frames.map(f=>({evidenceId:f.evidenceId,sha256:"a".repeat(64)}));
 const calibration={id:id(8),organization_id:id(1),camera_id:id(2),zone_id:id(4),profile_id:id(9),zone_polygon:polygon,branch_code:"37766",terminal_id:"8CFE728B0857",measured_at:"2026-10-28T12:00:00Z",clock_offset_seconds:0,uncertainty_ms:50,approved:true,approval_reference:"test-only:measured",revoked_at:null};
 const proof={id:id(7),organization_id:id(1),session_id:id(3),digest,calibration_id:id(8),zone_context:zone.context,first_frame_at:"2026-10-28T12:00:00Z",frame_timings:frames.map((f,i)=>({...f,capturedAt:new Date(Date.parse("2026-10-28T12:00:00Z")+i*500).toISOString()})),uncertainty_ms:50,source:"observed_calibrated_pts",approved:true,approval_reference:"test-only:verified-pts",revoked_at:null,session_complete_verified:true,coverage_reference:"test-only:complete",units_comparable:true,units_reference:"test-only:unit-catalog"};
 const visual={version:1,digest,sequence,zoneContext:zone.context,analysis:{status:"completed",reason:null,result:{version:1,sessionActivity:"checkout",tracks:[{trackId:"one",confidence:.99,probableClass:"packaged_item",movements:[{movement:"presented",confidence:.99,evidenceIds:[id(10),id(11)]},{movement:"bagged",confidence:.99,evidenceIds:[id(12),id(13)]}]}],uncertainties:[]},usage:{status:"known",provider:"deepinfra",model:"test",responseId:"r",inputTokens:20,cachedInputTokens:0,outputTokens:30,latencyMs:10,providerCalls:1,estimatedCostUsd:.01}}};
 const context:TemporalReconciliationContext={version:1,sessionId:id(3),visualDigest:digest,sequence,frames,visual,timing:{proof,calibration},zone:{profileId:id(9),zoneId:id(4),polygon},peers:[],sales:[]};
 const sale={record:{sale_id:"one",branch_code:"37766",terminal_id:"8CFE728B0857",opened_at:"2026-10-28T12:00:00Z",received_at:"2026-10-28T12:00:02Z",reversed_at:null,has_item_cancellation:false,is_reversed:false,has_payment_record:true,total_amount:10,cancelled_amount:0,registered_units:1,cancelled_units:0},items:[{sale_reference:"a",product_code:"sku-one",quantity:1,is_cancelled:false,moved_at:null,cancelled_at:null}]};
 return {sequence,proof,calibration,context,sale};
}

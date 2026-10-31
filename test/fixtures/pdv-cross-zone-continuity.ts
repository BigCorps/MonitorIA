import {temporalVisualDigest} from '../../src/pdv-legal/temporal-session-executor';
import {parseTemporalZone} from '../../src/pdv-legal/temporal-zone';
import type {CrossZoneWindow} from '../../src/pdv-legal/cross-zone-continuity';
import type {TemporalReconciliationContext} from '../../src/pdv-legal/temporal-reconciliation';
export const syntheticId=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
export const syntheticNow=Date.parse('2026-10-28T12:01:00Z');
/** Exclusively synthetic server-record fixtures, not a proof producer or
 * real homologation. Names identify configured terminals, not tracked people. */
export function crossZoneFixture(){
 const make=(n:number,terminalId:string,left:number,right:number,first='2026-10-28T12:00:00Z')=>{
  const zone=parseTemporalZone(syntheticId(9),syntheticId(n+20),[{x:left,y:0},{x:right,y:0},{x:right,y:1},{x:left,y:1}]);
  const sequence={version:1 as const,organizationId:syntheticId(1),cameraId:syntheticId(2),sessionId:syntheticId(n),zoneId:zone.context.zoneId,branchId:'37766',terminalId,startedAt:first,endedAt:new Date(Date.parse(first)+1500).toISOString(),clock:{status:'unverified' as const,offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:true,maximumGapMs:500},frames:[0,500,1000,1500].map((offsetMs,i)=>({evidenceId:syntheticId(n*100+i),sequence:i,offsetMs}))};
  const digest=temporalVisualDigest(sequence),frames=sequence.frames.map(f=>({evidenceId:f.evidenceId,sha256:'a'.repeat(64)}));
  const calibration={id:syntheticId(n+30),organization_id:sequence.organizationId,camera_id:sequence.cameraId,zone_id:sequence.zoneId,profile_id:zone.context.profileId,zone_polygon:zone.polygon,branch_code:sequence.branchId,terminal_id:terminalId,measured_at:'2026-10-28T11:59:00Z',clock_offset_seconds:0,uncertainty_ms:50,approved:true,approval_reference:'synthetic-only:calibration',revoked_at:null};
  const proof={id:syntheticId(n+40),organization_id:sequence.organizationId,session_id:sequence.sessionId,digest,calibration_id:calibration.id,zone_context:zone.context,first_frame_at:first,frame_timings:frames.map((f,i)=>({...f,capturedAt:new Date(Date.parse(first)+i*500).toISOString()})),uncertainty_ms:50,source:'observed_calibrated_pts',approved:true,approval_reference:'synthetic-only:proof',revoked_at:null,session_complete_verified:true,coverage_reference:'synthetic-only:coverage',units_comparable:true,units_reference:'synthetic-only:units'};
  return {sequence,frames,timing:{proof,calibration},zone:{profileId:zone.context.profileId,zoneId:zone.context.zoneId,polygon:zone.polygon}};
 };
 const life=make(3,'8CFE728B0857',0,.45),ideal=make(4,'FC77706E2048',.55,1);
 const s=life.sequence,digest=temporalVisualDigest(s);
 const visual={version:1,digest,sequence:s,zoneContext:parseTemporalZone(life.zone.profileId,life.zone.zoneId,life.zone.polygon).context,analysis:{status:'completed',reason:null,result:{version:1,sessionActivity:'checkout',tracks:[{trackId:'synthetic-local-track',confidence:.99,probableClass:'packaged_item',movements:[{movement:'presented',confidence:.99,evidenceIds:s.frames.slice(0,2).map(f=>f.evidenceId)},{movement:'bagged',confidence:.99,evidenceIds:s.frames.slice(2).map(f=>f.evidenceId)}]}],uncertainties:[]},usage:{status:'known',provider:'deepinfra',model:'synthetic-only',responseId:'synthetic',inputTokens:0,cachedInputTokens:0,outputTokens:0,latencyMs:0,providerCalls:0,estimatedCostUsd:0}}};
 const context:TemporalReconciliationContext={version:1,sessionId:s.sessionId,visualDigest:digest,sequence:s,frames:life.frames,timing:life.timing,zone:life.zone,visual,peers:[],sales:[{record:{sale_id:'synthetic-life-sale',branch_code:s.branchId,terminal_id:s.terminalId,opened_at:s.startedAt,received_at:s.endedAt,reversed_at:null,has_item_cancellation:false,is_reversed:false,has_payment_record:true,total_amount:10,cancelled_amount:0,registered_units:1,cancelled_units:0},items:[{sale_reference:'synthetic',product_code:'synthetic-sku',quantity:1,is_cancelled:false,moved_at:null,cancelled_at:null}]}]};
 return {life,ideal,context,make};
}

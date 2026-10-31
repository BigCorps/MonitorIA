import {z} from "zod";
import {pdvTemporalSequenceSchema,assessPdvTemporalObservation,type PdvTemporalSequence} from "./temporal-sequence";
import {parseStoredTemporalVisual} from "./temporal-storage";
import {temporalVisualDigest,reconcilePdvTemporalVisual} from "./temporal-session-executor";
import {parseTemporalZone,sameTemporalZone} from "./temporal-zone";
import {storedSaleForConference} from "./stored-sale";
import type {PdvLegalSale} from "./contract";
const id=z.string().uuid(),sha=z.string().regex(/^[a-f0-9]{64}$/),instant=z.string().datetime({offset:true});
const reference=z.string().regex(/^[A-Za-z0-9:_-]{1,120}$/);
const frame=z.object({evidenceId:id,sha256:sha}).passthrough();
const proof=z.object({id,organization_id:id,session_id:id,digest:sha,calibration_id:id,zone_context:z.unknown(),first_frame_at:instant,
 frame_timings:z.array(z.object({evidenceId:id,sha256:sha,capturedAt:instant}).strict()).min(2).max(64),uncertainty_ms:z.coerce.number().finite().min(0).max(1000),source:z.literal("observed_calibrated_pts"),
 approved:z.literal(true),approval_reference:reference,revoked_at:z.null(),session_complete_verified:z.boolean(),coverage_reference:reference.nullable(),units_comparable:z.boolean(),units_reference:reference.nullable()}).passthrough();
const calibration=z.object({id,organization_id:id,camera_id:id,zone_id:id,profile_id:id,zone_polygon:z.unknown(),branch_code:z.string(),terminal_id:z.string(),measured_at:instant,clock_offset_seconds:z.coerce.number().finite().min(-86400).max(86400),uncertainty_ms:z.coerce.number().finite().min(0).max(1000),approved:z.literal(true),approval_reference:reference,revoked_at:z.null()}).passthrough();
export const temporalReconciliationResultSchema=z.object({version:z.literal(1),sessionId:id,visualDigest:sha,status:z.enum(["waiting_sale","inconclusive"]),reason:z.enum(["clock_unverified","coverage","vision_unavailable","ambiguous","quantity_semantics","sale_missing","sale_unfinished","model_not_homologated","invalid_context","zone_changed","abandoned","visual_uncertainty"]),candidateSaleKey:z.string().max(400).nullable(),registeredUnits:z.number().int().nonnegative().nullable(),observedUnits:z.number().int().nonnegative().nullable(),difference:z.number().int().nullable(),checkedAt:instant,partialTrackCount:z.number().int().min(0).max(100).nullable(),citedMovementCount:z.number().int().min(0).max(2000).nullable()}).strict();
export type CurrentTemporalReconciliation=z.infer<typeof temporalReconciliationResultSchema>;
export type TemporalReconciliationContext={crossZone?:unknown;version:1;sessionId:string;visualDigest:string;visual:unknown;sequence:unknown;frames:unknown;timing:unknown;zone:{profileId:string;zoneId:string;polygon:unknown};peers:readonly {sequence:unknown;frames:unknown;timing:unknown}[];sales:readonly {record:Record<string,unknown>;items:readonly Record<string,unknown>[]}[]};
/** A calibrated offset does not certify Agent wall times. Each immutable JPEG
 * must have its own approved observed-PTS UTC measurement from a server record.
 * This consumer never creates/approves that record from an upload or receipt. */
export function verifiedTemporalClock(sequence:PdvTemporalSequence,frames:unknown,timing:unknown,zoneContext:unknown,now=Date.now()){
 try{
  const t=z.object({proof,calibration}).strict().parse(timing),p=t.proof,c=t.calibration,actual=z.array(frame).min(2).max(64).parse(frames);
  if(p.organization_id!==sequence.organizationId||p.session_id!==sequence.sessionId||p.digest!==temporalVisualDigest(sequence)||p.calibration_id!==c.id||c.organization_id!==sequence.organizationId||c.camera_id!==sequence.cameraId||c.zone_id!==sequence.zoneId||c.branch_code!==sequence.branchId||c.terminal_id!==sequence.terminalId||!sameTemporalZone(p.zone_context,zoneContext)||!sameTemporalZone(parseTemporalZone(c.profile_id,c.zone_id,c.zone_polygon).context,zoneContext))return null;
  if(actual.length!==sequence.frames.length||p.frame_timings.length!==actual.length||new Set(actual.map(f=>f.evidenceId)).size!==actual.length)return null;
  if(sequence.frames[0]?.offsetMs!==0||p.first_frame_at!==p.frame_timings[0]?.capturedAt&&Date.parse(p.first_frame_at)!==Date.parse(p.frame_timings[0]!.capturedAt))return null;
  const measured=Date.parse(c.measured_at),first=Date.parse(p.first_frame_at),duration=Date.parse(sequence.endedAt)-Date.parse(sequence.startedAt),uncertainty=Math.max(c.uncertainty_ms,p.uncertainty_ms);
  if(measured>now||now-measured>=86400000||first<measured||first+duration>measured+86400000||first+duration>now+uncertainty)return null;
  for(const [i,f] of actual.entries()){
   const seen=p.frame_timings[i]!,relative=sequence.frames[i]!;
   if(f.evidenceId!==relative.evidenceId||seen.evidenceId!==f.evidenceId||seen.sha256!==f.sha256||Math.abs(Date.parse(seen.capturedAt)-(first+relative.offsetMs))>2)return null;
  }
  if(p.session_complete_verified&&!p.coverage_reference||p.units_comparable&&!p.units_reference)return null;
  return {sequence:{...sequence,startedAt:new Date(first).toISOString(),endedAt:new Date(first+duration).toISOString(),clock:{status:"measured" as const,offsetSeconds:c.clock_offset_seconds,uncertaintyMs:uncertainty},coverage:{...sequence.coverage,sessionComplete:sequence.coverage.sessionComplete&&p.session_complete_verified}},unitsComparable:p.units_comparable};
 }catch{return null;}
}
function candidates(sequence:PdvTemporalSequence,sales:readonly PdvLegalSale[]){
 const start=Date.parse(sequence.startedAt)+sequence.clock.offsetSeconds*1000,end=Date.parse(sequence.endedAt)+sequence.clock.offsetSeconds*1000;
 return sales.filter(s=>s.branchId===sequence.branchId&&s.terminalId===sequence.terminalId&&s.openedAt&&s.receivedAt&&Date.parse(s.receivedAt)>=Date.parse(s.openedAt)&&Date.parse(s.receivedAt)-Date.parse(s.openedAt)<=1800000&&Date.parse(s.openedAt)<=end+60000&&Date.parse(s.receivedAt)>=start-60000);
}
/** Pure deterministic computation: imports no AI provider/client and never
 * certifies a generic model, even when all arithmetic diagnostics are available. */
export function computeCurrentTemporalReconciliation(raw:TemporalReconciliationContext,now=Date.now()):CurrentTemporalReconciliation{
 const sequence=pdvTemporalSequenceSchema.parse(raw.sequence),stored=parseStoredTemporalVisual(raw.visual);
 let result:CurrentTemporalReconciliation={version:1,sessionId:sequence.sessionId,visualDigest:temporalVisualDigest(sequence),status:"inconclusive",reason:"invalid_context",candidateSaleKey:null,registeredUnits:null,observedUnits:null,difference:null,checkedAt:new Date(now).toISOString(),partialTrackCount:null,citedMovementCount:null};
 const finish=(patch:Partial<CurrentTemporalReconciliation>)=>temporalReconciliationResultSchema.parse({...result,...patch});
 if(raw.version!==1||raw.sessionId!==sequence.sessionId||raw.visualDigest!==result.visualDigest||stored.digest!==result.visualDigest||temporalVisualDigest(stored.sequence)!==result.visualDigest||raw.peers.length>500||raw.sales.length>500)return result;
 const zone=parseTemporalZone(raw.zone.profileId,raw.zone.zoneId,raw.zone.polygon);
 if(!sameTemporalZone(stored.zoneContext,zone.context))return finish({reason:"zone_changed"});
 if(!stored.analysis.result)return finish({reason:"vision_unavailable"});
 const partial=assessPdvTemporalObservation(sequence,stored.analysis.result);
 if(partial.reason==="invalid_observation")return result;
 result={...result,partialTrackCount:stored.analysis.result.tracks.length,citedMovementCount:partial.samples.length};
 if(stored.analysis.result.sessionActivity==="abandoned")return finish({reason:"abandoned"});
 const verified=verifiedTemporalClock(sequence,raw.frames,raw.timing,zone.context,now);
 if(!verified)return finish({reason:"clock_unverified"});
 const current=verified.sequence;
 if(!current.coverage.sessionComplete||current.coverage.maximumGapMs>500)return finish({reason:"coverage"});
 const sales=raw.sales.map(s=>storedSaleForConference(s.record,s.items));
 if(sales.some(s=>s.branchId!==current.branchId||s.terminalId!==current.terminalId))return result;
 if(sales.some(s=>!s.openedAt||!s.receivedAt))return finish({reason:"sale_unfinished"});
 const matches=candidates(current,sales);
 if(!matches.length)return finish({status:"waiting_sale",reason:"sale_missing"});
 if(matches.length!==1)return finish({reason:"ambiguous"});
 const sale=matches[0]!;
 // One sale may not be associated with two plausible visual sessions. A peer
 // without verified time cannot be ruled out using its client wall clock.
 for(const peer of raw.peers){
  const p=pdvTemporalSequenceSchema.safeParse(peer.sequence);if(!p.success||p.data.organizationId!==current.organizationId||p.data.branchId!==current.branchId||p.data.terminalId!==current.terminalId)return finish({reason:"ambiguous"});
  const time=verifiedTemporalClock(p.data,peer.frames,peer.timing,zone.context,now);
  if(!time||candidates(time.sequence,[sale]).length)return finish({reason:"ambiguous"});
 }
 if(sale.zeroTotalCandidate||sale.reversed||!sale.paymentRecorded)return finish({reason:"sale_unfinished"});
 if(!verified.unitsComparable)return finish({reason:"quantity_semantics"});
 const comparison=reconcilePdvTemporalVisual(stored,current,[sale],{unitsComparable:true,uniqueSessionForSale:true});
 if(!comparison.diagnostic||comparison.diagnostic.status==="inconclusive")return finish({reason:comparison.reason==="quantity_semantics"?"quantity_semantics":comparison.reason==="uncertainty"?"visual_uncertainty":comparison.reason==="coverage"?"coverage":"vision_unavailable"});
 return finish({reason:"model_not_homologated",candidateSaleKey:comparison.diagnostic.saleKey,registeredUnits:comparison.diagnostic.registeredUnits,observedUnits:comparison.diagnostic.observedUnits,difference:comparison.diagnostic.difference});
}

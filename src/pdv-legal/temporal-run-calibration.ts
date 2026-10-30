import {createHash} from "node:crypto";
import {z} from "zod";
import {pdvTemporalSequenceSchema} from "./temporal-sequence";
import {temporalVisualDigest} from "./temporal-session-executor";
import {validateTemporalSourceProvenance} from "./temporal-provenance";
import {sameTemporalZone,parseTemporalZone,type TemporalZoneContext} from "./temporal-zone";
const id=z.string().uuid(),sha=z.string().regex(/^[a-f0-9]{64}$/),instant=z.string().datetime({offset:true});
const reference=z.string().regex(/^[A-Za-z0-9:_-]{1,120}$/);
export const runCalibrationRequestSchema=z.object({cameraId:id,measurements:z.array(z.object({sessionId:id,evidenceId:id,observedUtc:instant,uncertaintyMs:z.number().finite().min(1).max(500)}).strict()).length(2),
 measurementReference:reference,clockReference:reference,clockOffsetSeconds:z.number().finite().min(-86400).max(86400),clockUncertaintyMs:z.number().finite().min(1).max(500),
 maxDriftPpm:z.number().finite().min(1).max(200),direction:z.enum(["left-to-right","right-to-left","top-to-bottom","bottom-to-top"]),
}).strict();
export type RunCalibrationEvidence={sessionId:string;agentId:string;sequence:unknown;frames:readonly {evidenceId:string;sha256:string}[];provenance:unknown;expiresAt:string};
export type RunAnchorMeasurement={sessionId:string;evidenceId:string;sha256:string;sourcePtsMs:number;sourceManifestDigest:string;observedUtc:string;uncertaintyMs:number};
const measurement=z.object({sessionId:id,evidenceId:id,sha256:sha,sourcePtsMs:z.number().finite().min(-1e12).max(1e12),sourceManifestDigest:sha,observedUtc:instant,uncertaintyMs:z.number().finite().min(1).max(500)}).strict();
/** Human supplied UTC is accepted only as a draft measurement. Evidence/PTS,
 * run and scope are resolved from immutable authenticated uploads, not a form. */
export function buildRunCalibrationCandidate(raw:unknown,organizationId:string,userId:string,evidence:readonly RunCalibrationEvidence[],zone:{context:TemporalZoneContext;polygon:readonly {x:number;y:number}[]},now=Date.now()){
 const request=runCalibrationRequestSchema.parse(raw);id.parse(organizationId);id.parse(userId);
 const measurements:RunAnchorMeasurement[]=[];let sequence:ReturnType<typeof pdvTemporalSequenceSchema.parse>|null=null,runId:string|null=null,agentId:string|null=null;
 for(const m of request.measurements){
  const found=evidence.find(e=>e.sessionId===m.sessionId);if(!found||!(Date.parse(found.expiresAt)>now))throw new Error("pdv_clock_evidence_unavailable");
  const s=pdvTemporalSequenceSchema.parse(found.sequence),p=validateTemporalSourceProvenance(found.provenance,s,found.frames),frame=p.frames.find(f=>f.evidenceId===m.evidenceId);
  if(!frame||s.organizationId!==organizationId||s.cameraId!==request.cameraId||s.zoneId!==zone.context.zoneId||sequence&&(s.branchId!==sequence.branchId||s.terminalId!==sequence.terminalId)||runId&&runId!==p.runId||agentId&&agentId!==found.agentId)throw new Error("pdv_clock_scope_invalid");
  id.parse(found.agentId);sequence=s;runId=p.runId;agentId=found.agentId;
  measurements.push({...m,sha256:frame.sha256,sourcePtsMs:frame.sourcePtsMs,sourceManifestDigest:p.sourceManifestDigest});
 }
 const [first,last]=measurements as [RunAnchorMeasurement,RunAnchorMeasurement],elapsed=last.sourcePtsMs-first.sourcePtsMs,observed=Date.parse(last.observedUtc)-Date.parse(first.observedUtc);
 if(first.sessionId===last.sessionId&&first.evidenceId===last.evidenceId||elapsed<10000||elapsed>600000||observed<=0||Math.abs(observed-elapsed)>first.uncertaintyMs+last.uncertaintyMs+elapsed*request.maxDriftPpm/1e6)throw new Error("pdv_clock_measurement_inconsistent");
 const start=Date.parse(first.observedUtc),anchorUtc=Date.parse(last.observedUtc),uncertainty=request.clockUncertaintyMs+last.uncertaintyMs;
 if(start>now||now-start>86400000||anchorUtc>now+last.uncertaintyMs||uncertainty>=1000)throw new Error("pdv_clock_measurement_expired");
 const until=Math.min(start+86400000,anchorUtc+(1000-uncertainty)*1e6/request.maxDriftPpm);
 if(until<=now+1000||!sequence||!runId||!agentId)throw new Error("pdv_clock_measurement_expired");
 return {organization_id:organizationId,camera_id:sequence.cameraId,zone_id:sequence.zoneId,profile_id:zone.context.profileId,zone_polygon:zone.polygon,branch_code:sequence.branchId,terminal_id:sequence.terminalId,
  measured_at:new Date(start).toISOString(),clock_offset_seconds:request.clockOffsetSeconds,uncertainty_ms:uncertainty,direction:request.direction,approved:false as const,approval_reference:null,revoked_at:null,
  run_id:runId,run_agent_id:agentId,run_anchor_pts_ms:last.sourcePtsMs,run_anchor_utc:last.observedUtc,run_max_drift_ppm:request.maxDriftPpm,run_valid_until:new Date(until).toISOString(),
  run_anchor_evidence:measurements,run_measurement_reference:request.measurementReference,run_clock_reference:request.clockReference,run_created_by:userId,run_approved_by:null};
}
const approvedRunCalibration=z.object({id,organization_id:id,camera_id:id,zone_id:id,profile_id:id,branch_code:z.string(),terminal_id:z.string(),measured_at:instant,clock_offset_seconds:z.coerce.number().finite().min(-86400).max(86400),uncertainty_ms:z.coerce.number().finite().min(1).max(999),approved:z.literal(true),approval_reference:reference,revoked_at:z.null(),zone_polygon:z.unknown(),
 run_id:id,run_agent_id:id,run_anchor_pts_ms:z.coerce.number().finite().min(-1e12).max(1e12),run_anchor_utc:instant,run_max_drift_ppm:z.coerce.number().finite().min(1).max(200),run_valid_until:instant,run_anchor_evidence:z.array(measurement).length(2),run_measurement_reference:reference,run_clock_reference:reference,run_created_by:id,run_approved_by:id}).passthrough();
/** Automatic per-session producer after a separately approved run measurement.
 * Time never grants complete coverage, comparable units or model approval. */
export function deriveRunTimingProof(input:{sequence:unknown;frames:readonly {evidenceId:string;sha256:string}[];provenance:unknown;agentId:string;calibration:unknown;zoneContext:TemporalZoneContext;now?:number}){
 const s=pdvTemporalSequenceSchema.parse(input.sequence),p=validateTemporalSourceProvenance(input.provenance,s,input.frames),c=approvedRunCalibration.parse(input.calibration),now=input.now??Date.now();
 if(c.organization_id!==s.organizationId||c.camera_id!==s.cameraId||c.zone_id!==s.zoneId||c.branch_code!==s.branchId||c.terminal_id!==s.terminalId||c.run_id!==p.runId||c.run_agent_id!==input.agentId||c.profile_id!==input.zoneContext.profileId||!sameTemporalZone(input.zoneContext,parseTemporalZone(c.profile_id,c.zone_id,c.zone_polygon).context))throw new Error("pdv_clock_scope_invalid");
 const [a,b]=c.run_anchor_evidence;
 if(!a||!b||a.evidenceId===b.evidenceId&&a.sessionId===b.sessionId||b.sourcePtsMs-a.sourcePtsMs<10000||b.sourcePtsMs-a.sourcePtsMs>600000||Date.parse(b.observedUtc)<=Date.parse(a.observedUtc)||Math.abs(Date.parse(b.observedUtc)-Date.parse(a.observedUtc)-(b.sourcePtsMs-a.sourcePtsMs))>a.uncertaintyMs+b.uncertaintyMs+(b.sourcePtsMs-a.sourcePtsMs)*c.run_max_drift_ppm/1e6||c.run_anchor_pts_ms!==b.sourcePtsMs||Date.parse(c.run_anchor_utc)!==Date.parse(b.observedUtc)||Date.parse(c.measured_at)!==Date.parse(a.observedUtc)||c.uncertainty_ms<b.uncertaintyMs)throw new Error("pdv_clock_measurement_inconsistent");
 const anchor=Date.parse(c.run_anchor_utc),measured=Date.parse(c.measured_at),until=Date.parse(c.run_valid_until);
 if(measured>now||now-measured>=86400000||until<=now||until>measured+86400000)throw new Error("pdv_clock_measurement_expired");
 const first=p.frames[0]!,last=p.frames.at(-1)!,firstUtc=anchor+first.sourcePtsMs-c.run_anchor_pts_ms,lastUtc=anchor+last.sourcePtsMs-c.run_anchor_pts_ms;
 const uncertainty=Math.ceil(c.uncertainty_ms+Math.max(Math.abs(first.sourcePtsMs-c.run_anchor_pts_ms),Math.abs(last.sourcePtsMs-c.run_anchor_pts_ms))*c.run_max_drift_ppm/1e6+2);
 if(first.sourcePtsMs<c.run_anchor_pts_ms||firstUtc<measured||lastUtc>until||lastUtc>now+uncertainty||uncertainty>1000)throw new Error("pdv_clock_measurement_expired");
 const digest=temporalVisualDigest(s),hash=createHash("sha256").update(JSON.stringify({organizationId:s.organizationId,sessionId:s.sessionId,digest,calibrationId:c.id,provenance:p})).digest("hex");
 const proofId=`${hash.slice(0,8)}-${hash.slice(8,12)}-5${hash.slice(13,16)}-a${hash.slice(17,20)}-${hash.slice(20,32)}`;
 return {id:proofId,organization_id:s.organizationId,session_id:s.sessionId,digest,calibration_id:c.id,zone_context:input.zoneContext,first_frame_at:new Date(firstUtc).toISOString(),frame_timings:p.frames.map(f=>({evidenceId:f.evidenceId,sha256:f.sha256,capturedAt:new Date(anchor+f.sourcePtsMs-c.run_anchor_pts_ms).toISOString()})),uncertainty_ms:uncertainty,
  source:"observed_calibrated_pts" as const,session_complete_verified:false,coverage_reference:null,units_comparable:false,units_reference:null,approved:true,approval_reference:c.approval_reference,revoked_at:null};
}

import {z} from "zod";
import {countCrossings,type CrossingSample} from "./visual-crossings";
import {storedProductHintSchema} from "./product-context";
const uuid=z.string().uuid(),instant=z.string().datetime({offset:true});
const frame=z.object({evidenceId:uuid,sequence:z.number().int().min(0).max(63),offsetMs:z.number().int().min(0).max(1800000)}).strict();
/** Evidence identifiers are resolved/authorized server-side. No paths, URLs,
 * credentials, receipt items or personal identity belong in this contract. */
export const pdvTemporalSequenceSchema=z.object({
 version:z.union([z.literal(1),z.literal(2)]),organizationId:uuid,cameraId:uuid,sessionId:uuid,zoneId:uuid,
 localReceipt:z.discriminatedUnion("provider",[z.object({provider:z.literal("syndata"),moduleId:uuid,saleId:z.string().regex(/^\d{1,120}$/)}).strict(),z.object({provider:z.literal("onii"),moduleId:uuid,saleId:z.string().regex(/^[0-9a-f]{24}$/i)}).strict()]).optional(),
 branchId:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,29}$/),terminalId:z.string().regex(/^(?:[A-Fa-f0-9]{12}|[1-9]\d{0,9})$/),
 startedAt:instant,endedAt:instant,
 clock:z.object({status:z.enum(["measured","unverified"]),offsetSeconds:z.number().min(-86400).max(86400),uncertaintyMs:z.number().min(0).max(86400000).nullable()}).strict(),
 coverage:z.object({sessionComplete:z.boolean(),maximumGapMs:z.number().int().min(1).max(1800000)}).strict(),
 frames:z.array(frame).min(2).max(64),
}).strict().superRefine((value,ctx)=>{
 if(value.version===1?(!!value.localReceipt||! /^[A-Fa-f0-9]{12}$/.test(value.terminalId)):(!value.localReceipt||! /^[1-9]\d{0,9}$/.test(value.terminalId)||value.coverage.sessionComplete||value.clock.status!=="unverified"))ctx.addIssue({code:"custom",message:"source_contract"});
 if(value.localReceipt?.provider!=="onii"&&!/^[1-9]\d{0,9}$/.test(value.branchId))ctx.addIssue({code:"custom",message:"branch_contract"});
 const duration=Date.parse(value.endedAt)-Date.parse(value.startedAt);
 if(!Number.isFinite(duration)||duration<=0||duration>1800000)ctx.addIssue({code:"custom",message:"session_duration"});
 if(new Set(value.frames.map(f=>f.evidenceId)).size!==value.frames.length)ctx.addIssue({code:"custom",message:"duplicate_evidence"});
 let previous=-1,maxGap=0;
 value.frames.forEach((f,i)=>{
  if(f.sequence!==i||f.offsetMs<=previous||f.offsetMs>duration)ctx.addIssue({code:"custom",message:"frame_order_or_time"});
  maxGap=Math.max(maxGap,f.offsetMs-(i?previous:0));previous=f.offsetMs;
 });
 maxGap=Math.max(maxGap,duration-previous);
 if(maxGap>value.coverage.maximumGapMs)ctx.addIssue({code:"custom",message:"coverage_gap_underreported"});
 if(value.clock.status==="measured"&&value.clock.uncertaintyMs===null)ctx.addIssue({code:"custom",message:"clock_uncertainty_required"});
});
export type PdvTemporalSequence=z.infer<typeof pdvTemporalSequenceSchema>;
const movement=z.object({movement:z.enum(["on_counter","presented","bagged","returned","occluded"]),evidenceIds:z.array(uuid).min(2).max(8),confidence:z.number().min(0).max(1)}).strict();
export const pdvTemporalObservationSchema=z.object({
 version:z.literal(1),sessionActivity:z.enum(["checkout","abandoned","uncertain"]),
 tracks:z.array(z.object({trackId:z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),confidence:z.number().min(0).max(1),
  probableClass:z.enum(["packaged_item","bottle_or_can","produce","other_object","unknown","other_merchandise"]).nullable(),movements:z.array(movement).min(1).max(20)}).strict()).max(100),
 excludedObjects:z.array(z.object({kind:z.enum(["phone","payment_card","keys","wallet","payment_terminal","receipt","personal_object"]),evidenceId:uuid,confidence:z.number().min(0).max(1)}).strict()).max(12).optional(),
 counterSnapshots:z.array(z.object({evidenceId:uuid,visibleItems:z.number().int().min(1).max(100),confidence:z.number().min(0).max(1)}).strict()).max(6).optional(),
 // A separate, single-frame estimate of physically separable commercial items.
 // Not a trajectory, crossing, fiscal quantity, or independent second count.
 possibleProductSnapshots:z.array(z.object({evidenceId:uuid,possibleItems:z.number().int().min(1).max(30),confidence:z.number().min(.75).max(1)}).strict()).max(6).optional(),
 // Optional, first-pass corroboration for attended checkouts. Old observations
 // without this field keep the conservative overlap algorithm unchanged.
 distinctTrackGroups:z.array(z.object({trackIds:z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/)).min(2).max(12),
   evidenceIds:z.array(uuid).length(2),confidence:z.number().min(0).max(1)}).strict()).max(6).optional(),
 // Optional appearance-only hints are independent of trajectory and fiscal counts.
 productTypeHints:z.array(storedProductHintSchema).max(8).optional(),
 uncertainties:z.array(z.enum(["occlusion","fast_motion","unidentified_object","identity_ambiguous","incomplete_trajectory","insufficient_sequence","camera_angle","lighting","other"])).max(9),
}).strict();
export type PdvTemporalObservation=z.infer<typeof pdvTemporalObservationSchema>;
export type PdvTemporalAssessment=Readonly<{status:"inconclusive";reason:"invalid_observation"|"coverage"|"uncertainty"|"model_not_homologated";diagnosticCount:number|null;samples:readonly CrossingSample[]}>;
/** Generic model output is diagnostic, never a certified object detector.
 * Relative tracking is allowed before clock calibration; association to a real
 * sale remains a separate authorized, clock-aware deterministic operation. */
export function assessPdvTemporalObservation(rawSequence:unknown,rawObservation:unknown):PdvTemporalAssessment{
 const sequence=pdvTemporalSequenceSchema.safeParse(rawSequence),observation=pdvTemporalObservationSchema.safeParse(rawObservation);
 const invalid=():PdvTemporalAssessment=>({status:"inconclusive",reason:"invalid_observation",diagnosticCount:null,samples:[]});
 if(!sequence.success||!observation.success)return invalid();
 const s=sequence.data,o=observation.data,byId=new Map(s.frames.map(f=>[f.evidenceId,f]));
 if(new Set(o.tracks.map(t=>t.trackId)).size!==o.tracks.length||new Set(o.uncertainties).size!==o.uncertainties.length)return invalid();
 const samples:CrossingSample[]=[];
 for(const track of o.tracks){
  let last=-1;
  for(const [index,m] of track.movements.entries()){
   const refs=m.evidenceIds.map(id=>byId.get(id));
   if(refs.some(r=>!r)||new Set(m.evidenceIds).size!==m.evidenceIds.length)return invalid();
   const frames=refs as PdvTemporalSequence["frames"];
   if(frames.some((f,i)=>i>0&&f.offsetMs<=frames[i-1]!.offsetMs))return invalid();
   const when=frames[frames.length-1]!.offsetMs;
   if(when<=last)return invalid();last=when;
   // Static visual presence on the counter is NOT a purchase/transfer
   // crossing. Keep it for UI counts, never send it into fiscal reconciliation.
   if(m.movement!=="on_counter")samples.push({observationId:`${track.trackId}-${index}`,trackId:track.trackId,movement:m.movement,
    timestamp:new Date(Date.parse(s.startedAt)+when).toISOString(),confidence:Math.min(track.confidence,m.confidence)});
  }
 }
 if(!s.coverage.sessionComplete||s.coverage.maximumGapMs>500)return {status:"inconclusive",reason:"coverage",diagnosticCount:null,samples};
 if(o.uncertainties.length||o.sessionActivity!=="checkout"||o.tracks.some(t=>t.probableClass==="other_object"||t.probableClass==="unknown"))return {status:"inconclusive",reason:"uncertainty",diagnosticCount:null,samples};
 const count=countCrossings({branchId:s.branchId,terminalId:s.terminalId,startedAt:s.startedAt,endedAt:s.endedAt,clockOffsetSeconds:s.clock.offsetSeconds,samples});
 return {status:"inconclusive",reason:count.status==="counted"?"model_not_homologated":"uncertainty",diagnosticCount:count.status==="counted"?count.visual.observedUnits:null,samples};
}

import {createHash} from "node:crypto";
import {pdvTemporalSequenceSchema,assessPdvTemporalObservation,type PdvTemporalSequence} from "./temporal-sequence";
import type {analyzePdvTemporalSequence} from "../vision/pdv-temporal-provider";
import {compareCheckout,type CheckoutComparison} from "./reconciliation";
import type {PdvLegalSale} from "./contract";
import {sameTemporalZone,type TemporalZoneContext} from "./temporal-zone";

/** Strict, input-independent diagnostic fields. Never log provider errors, frame
 * bytes, paths, URLs, credentials, or identifiers from a private PDV session. */
export type TemporalProcessingStage="authorize"|"load"|"claim"|"resolve_frames"|"validate_frames"|"reauthorize"|"provider"|"commit";
export function temporalProcessingFailureDiagnostic(
 stage:TemporalProcessingStage,elapsedMs:number,providerCallMayHaveStarted:boolean,frameCount:number,
){
 return {stage,elapsedMs:Number.isFinite(elapsedMs)&&elapsedMs>=0?Math.min(180000,Math.round(elapsedMs)):null,
  providerCallMayHaveStarted,frameCount:Number.isInteger(frameCount)&&frameCount>=2&&frameCount<=64?frameCount:null};
}
export type TemporalProviderAnalysis=Awaited<ReturnType<typeof analyzePdvTemporalSequence>>;
export type StoredTemporalVisual=Readonly<{version:1;digest:string;sequence:PdvTemporalSequence;analysis:TemporalProviderAnalysis;zoneContext?:TemporalZoneContext}>;
export type TemporalSessionLease=Readonly<{token:string;deadline:string}>;
export type TemporalSessionStorage=Readonly<{
 /** Implementations MUST serialize claim by org/session/digest, consume a durable
  * attempt permit, enforce deadline/budget, and fence every commit/failure. */
 loadVisual:(sequence:PdvTemporalSequence,digest:string)=>Promise<StoredTemporalVisual|null>;
 claim:(sequence:PdvTemporalSequence,digest:string)=>Promise<TemporalSessionLease|null>;
 commitVisual:(sequence:PdvTemporalSequence,digest:string,lease:TemporalSessionLease,value:StoredTemporalVisual)=>Promise<boolean>;
 recordFailure:(sequence:PdvTemporalSequence,digest:string,lease:TemporalSessionLease,value:{code:"processing_failed";providerCalls:"unknown"})=>Promise<void>;
}>;
export type TemporalSessionDependencies=Readonly<{
 enabled:boolean;
 authorize:(sequence:PdvTemporalSequence)=>Promise<boolean>;
 storage:TemporalSessionStorage;
 /** Must re-authorize every private immutable evidence ID and content hash.
  * Never accept an arbitrary URL/path from the sequence or browser. */
 resolveFrames:(sequence:PdvTemporalSequence,signal:AbortSignal)=>Promise<readonly {evidenceId:string;dataUrl:string}[]>;
 analyze:typeof analyzePdvTemporalSequence;
 now?:()=>number;
 /** Required by current-stack runtime. Optional only for provider-independent
  * deterministic tests/legacy diagnostic callers, never current storage. */
 zoneContext?:TemporalZoneContext;
}>;
function canonical(v:unknown):string{if(v===null||typeof v!=="object")return JSON.stringify(v);if(Array.isArray(v))return `[${v.map(canonical).join(",")}]`;const o=v as Record<string,unknown>;return `{${Object.keys(o).sort().map(k=>`${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;}
/** Calibration can improve later without paying for the same relative sequence
 * again. Evidence IDs must be immutable/hash-bound at the resolver boundary. */
export function temporalVisualDigest(raw:unknown):string{
 const seq=pdvTemporalSequenceSchema.parse(raw);
 const {clock:_,startedAt,endedAt,...stable}=seq;
 return createHash("sha256").update(canonical({...stable,durationMs:Date.parse(endedAt)-Date.parse(startedAt)})).digest("hex");
}
export type TemporalSessionOutcome=
 | Readonly<{status:"off"|"invalid"|"denied"|"busy"|"lease_lost"|"unavailable"}>
 | Readonly<{status:"stored"|"reused";visual:StoredTemporalVisual}>;
export async function processPdvTemporalSession(raw:unknown,deps:TemporalSessionDependencies):Promise<TemporalSessionOutcome>{
 if(!deps.enabled)return {status:"off"};
 const parsed=pdvTemporalSequenceSchema.safeParse(raw);if(!parsed.success)return {status:"invalid"};
 const sequence=parsed.data,digest=temporalVisualDigest(sequence),now=deps.now??Date.now;
 const started=performance.now();let stage:TemporalProcessingStage="authorize";
 let lease:TemporalSessionLease|null=null;
 let paidAttempt=false;
 try{
  if(!await deps.authorize(sequence))return {status:"denied"};
  stage="load";const existing=await deps.storage.loadVisual(sequence,digest);
  if(existing){if(existing.digest!==digest||temporalVisualDigest(existing.sequence)!==digest||deps.zoneContext&&!sameTemporalZone(existing.zoneContext,deps.zoneContext))throw new Error();return {status:"reused",visual:existing};}
  stage="claim";lease=await deps.storage.claim(sequence,digest);if(!lease)return {status:"busy"};
  const expires=Date.parse(lease.deadline);
  if(!lease.token||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(lease.deadline)||!Number.isFinite(expires)||expires<=now())return {status:"lease_lost"};
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),Math.min(15000,expires-now()));
  let images:readonly {evidenceId:string;dataUrl:string}[];
  stage="resolve_frames";try{images=await deps.resolveFrames(sequence,controller.signal);}finally{clearTimeout(timer);}
  stage="validate_frames";if(controller.signal.aborted||expires<=now())throw new Error();
  const expected=sequence.frames.map(f=>f.evidenceId);
  if(images.length!==expected.length||new Set(images.map(f=>f.evidenceId)).size!==expected.length||images.some((f,i)=>f.evidenceId!==expected[i]))throw new Error();
  // Revocation between claim/download and provider call is checked again.
  stage="reauthorize";if(!await deps.authorize(sequence))throw new Error();
  if(expires-now()<1000)throw new Error();
  stage="provider";paidAttempt=true;
  const analysis=await deps.analyze(sequence,images,{timeoutMs:Math.min(60000,expires-now()-250)});
  const visual:StoredTemporalVisual={version:1,digest,sequence,analysis,...(deps.zoneContext?{zoneContext:deps.zoneContext}:{})};
  if(expires<=now())return {status:"lease_lost"};
  stage="commit";const committed=await deps.storage.commitVisual(sequence,digest,lease,visual);
  if(!committed)console.warn("pdv_temporal_commit_not_accepted",temporalProcessingFailureDiagnostic(stage,performance.now()-started,paidAttempt,sequence.frames.length));
  return committed?{status:"stored",visual}:{status:"lease_lost"};
 }catch{
  console.warn("pdv_temporal_processing_unavailable",temporalProcessingFailureDiagnostic(stage,performance.now()-started,paidAttempt,sequence.frames.length));
  // Do not guess zero cost after a provider exception; the durable permit stays
  // consumed. Existing usage data from successful/error envelopes is persisted.
  if(lease&&paidAttempt)await deps.storage.recordFailure(sequence,digest,lease,{code:"processing_failed",providerCalls:"unknown"}).catch(()=>undefined);
  return {status:"unavailable"};
 }
}
export type TemporalReconciliation=Readonly<{status:"waiting_sale"|"inconclusive";reason:string;diagnostic:CheckoutComparison|null}>;
/** Deterministic recheck only: no provider/client, images or paid calls. Relative
 * visual observations can precede sale publication and clock calibration. */
export function reconcilePdvTemporalVisual(stored:StoredTemporalVisual,currentRaw:unknown,sales:readonly PdvLegalSale[],context:{unitsComparable:boolean;uniqueSessionForSale:boolean}):TemporalReconciliation{
 const current=pdvTemporalSequenceSchema.safeParse(currentRaw);
 if(!current.success||stored.digest!==temporalVisualDigest(current.data)||stored.digest!==temporalVisualDigest(stored.sequence))return {status:"inconclusive",reason:"sequence_mismatch",diagnostic:null};
 const sequence=current.data;
 if(!stored.analysis.result)return {status:"inconclusive",reason:"vision_unavailable",diagnostic:null};
 const visual=assessPdvTemporalObservation(sequence,stored.analysis.result);
 if(visual.diagnosticCount===null)return {status:"inconclusive",reason:visual.reason,diagnostic:null};
 if(sequence.clock.status!=="measured"||sequence.clock.uncertaintyMs===null||sequence.clock.uncertaintyMs>1000)return {status:"inconclusive",reason:"clock",diagnostic:null};
 if(!context.unitsComparable||!context.uniqueSessionForSale)return {status:"inconclusive",reason:!context.unitsComparable?"quantity_semantics":"ambiguous",diagnostic:null};
 const comparison=compareCheckout({branchId:sequence.branchId,terminalId:sequence.terminalId,startedAt:sequence.startedAt,endedAt:sequence.endedAt,clockOffsetSeconds:sequence.clock.offsetSeconds,observedUnits:visual.diagnosticCount,countConfidence:1},sales);
 if(comparison.status==="inconclusive"&&comparison.reason==="sale_missing")return {status:"waiting_sale",reason:"sale_missing",diagnostic:comparison};
 // The synthetic confidence used above is only to exercise quantity arithmetic;
 // it is never presented as measured detector accuracy or a final verdict.
 return {status:"inconclusive",reason:"model_not_homologated",diagnostic:comparison};
}

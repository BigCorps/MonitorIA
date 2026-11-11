import {z} from "zod";
import {pdvTemporalSequenceSchema,pdvTemporalObservationSchema,type PdvTemporalSequence} from "./temporal-sequence";
import {temporalVisualDigest,type StoredTemporalVisual,type TemporalSessionStorage} from "./temporal-session-executor";
import type {VisualQueueRpc} from "./visual-queue";
import {temporalZoneContextSchema} from "./temporal-zone";
const uuid=z.string().uuid(),digestSchema=z.string().regex(/^[a-f0-9]{64}$/);
const usage=z.object({status:z.enum(["known","unknown"]),provider:z.enum(["deepinfra","openai"]),model:z.string().min(1).max(120),responseId:z.string().max(200).nullable(),inputTokens:z.number().int().nonnegative().nullable(),cachedInputTokens:z.number().int().nonnegative().nullable(),outputTokens:z.number().int().nonnegative().nullable(),latencyMs:z.number().nonnegative().max(120000),providerCalls:z.union([z.literal(0),z.literal(1)]),estimatedCostUsd:z.number().nonnegative().nullable()}).strict();
const visualSchema=z.object({version:z.literal(1),digest:digestSchema,sequence:pdvTemporalSequenceSchema,zoneContext:temporalZoneContextSchema,analysis:z.object({status:z.enum(["completed","inconclusive"]),result:pdvTemporalObservationSchema.nullable(),reason:z.enum(["incomplete_response","invalid_response","invalid_citations","timeout","provider_failed"]).nullable(),usage}).strict()}).strict();
const frameSchema=z.object({evidenceId:uuid,sha256:digestSchema,storagePath:z.string().min(1).max(250),byteSize:z.number().int().min(8).max(262144)}).strict();
export function parseStoredTemporalVisual(raw:unknown):StoredTemporalVisual{
 const value=visualSchema.parse(raw),a=value.analysis;
 if(a.status==="completed"?a.result===null||a.reason!==null:a.result!==null||a.reason===null)throw new Error("pdv_temporal_storage_response_invalid");
 return value as StoredTemporalVisual;
}
export type TemporalStoredFrame=z.infer<typeof frameSchema>;
/** Internal storage. Server must authorize integration/camera/zone and every
 * frame before register; this adapter never accepts browser URLs or images. */
export function makeTemporalStorage(rpc:VisualQueueRpc,organizationId:string):TemporalSessionStorage & {registerSequence:(raw:unknown,frames:readonly TemporalStoredFrame[])=>Promise<boolean>;reserveUpload:(raw:unknown,totalBytes:number,frames:readonly TemporalStoredFrame[])=>Promise<boolean>}{
 uuid.parse(organizationId);
 function input(raw:unknown,digest?:string){const seq=pdvTemporalSequenceSchema.parse(raw);if(seq.organizationId!==organizationId||digest&&temporalVisualDigest(seq)!==digest)throw new Error("pdv_temporal_scope_invalid");return seq;}
 async function call(name:string,args:Record<string,unknown>){const r=await rpc(name,{...args,p_org:organizationId});if(r.error)throw new Error("pdv_temporal_storage_unavailable");return r.data;}
 function args(sequence:PdvTemporalSequence,digest:string){const s=input(sequence,digest);return {p_session:s.sessionId,p_digest:digest};}
 return {
  async reserveUpload(raw,totalBytes,frames){const sequence=input(raw);const parsed=z.array(frameSchema).min(2).max(64).parse(frames);if(parsed.length!==sequence.frames.length||new Set(parsed.map(f=>f.evidenceId)).size!==parsed.length||parsed.reduce((s,f)=>s+f.byteSize,0)!==totalBytes||parsed.some((f,i)=>f.evidenceId!==sequence.frames[i]?.evidenceId||f.storagePath!==`${organizationId}/${sequence.sessionId}/${f.evidenceId}/${f.sha256}.jpg`))throw new Error("pdv_temporal_frames_invalid");if(!Number.isInteger(totalBytes)||totalBytes<1||totalBytes>2500*1024)throw new Error("pdv_temporal_frames_invalid");const value=await call("pdv_temporal_reserve_upload",{p_session:sequence.sessionId,p_digest:temporalVisualDigest(sequence),p_bytes:totalBytes,p_frames:parsed});if(typeof value!=="boolean")throw new Error("pdv_temporal_storage_response_invalid");return value;},
  async registerSequence(raw,frames){
   const sequence=input(raw),parsed=z.array(frameSchema).min(2).max(64).parse(frames);
   if(parsed.length!==sequence.frames.length||new Set(parsed.map(f=>f.evidenceId)).size!==parsed.length||parsed.reduce((s,f)=>s+f.byteSize,0)>2500*1024||parsed.some((f,i)=>f.evidenceId!==sequence.frames[i]?.evidenceId||f.storagePath!==`${organizationId}/${sequence.sessionId}/${f.evidenceId}/${f.sha256}.jpg`))throw new Error("pdv_temporal_frames_invalid");
   const value=await call("pdv_temporal_register",{p_session:sequence.sessionId,p_camera:sequence.cameraId,p_digest:temporalVisualDigest(sequence),p_sequence:sequence,p_frames:parsed});
   if(typeof value!=="boolean")throw new Error("pdv_temporal_storage_response_invalid");return value;
  },
  async loadVisual(sequence,digest){const data=await call("pdv_temporal_load",args(sequence,digest));if(data===null)return null;const value=visualSchema.parse(data);if(value.digest!==digest||temporalVisualDigest(value.sequence)!==digest||value.sequence.organizationId!==organizationId)throw new Error("pdv_temporal_storage_response_invalid");return value as StoredTemporalVisual;},
  async claim(sequence,digest){const data=await call("pdv_temporal_claim",args(sequence,digest));const rows=z.array(z.object({token:uuid,deadline:z.string().datetime({offset:true})}).strict()).max(1).parse(data);return rows[0]??null;},
  async commitVisual(sequence,digest,lease,raw){const value=visualSchema.parse(raw);if(value.digest!==digest||temporalVisualDigest(value.sequence)!==digest)throw new Error("pdv_temporal_scope_invalid");uuid.parse(lease.token);const data=await call("pdv_temporal_commit",{...args(sequence,digest),p_token:lease.token,p_visual:value});if(typeof data!=="boolean")throw new Error("pdv_temporal_storage_response_invalid");return data;},
  async recordFailure(sequence,digest,lease){uuid.parse(lease.token);await call("pdv_temporal_fail",{...args(sequence,digest),p_token:lease.token});},
 };
}

import {z} from 'zod';
const uuid=z.string().uuid();
export const androidTemporalContextSchema=z.object({sourceTiming:z.object({status:z.literal('reported_unverified'),source:z.literal('surface_texture'),frames:z.array(z.object({evidenceId:uuid,sha256:z.string().regex(/^[a-f0-9]{64}$/),sourcePtsNs:z.string().regex(/^[0-9]{1,19}$/).nullable()}).strict()).min(2).max(64)}).strict(),captureSessionId:uuid,streamId:uuid,scopeRevision:z.string().regex(/^[a-f0-9]{64}$/),windowIndex:z.number().int().min(0).max(100000000),previousSequenceId:uuid.nullable(),monotonicStartMs:z.number().int().nonnegative(),monotonicEndMs:z.number().int().positive(),closeReason:z.enum(['quiet','bounded_window','stream_interrupted','scope_changed','resource_pause','lease_expired','clock_changed','recovered_checkpoint']),captureGapReason:z.enum(['cadence_budget']).nullable(),continuousFromPrevious:z.boolean()}).strict().superRefine((v,c)=>{if(v.monotonicEndMs<=v.monotonicStartMs||v.monotonicEndMs-v.monotonicStartMs>16000)c.addIssue({code:'custom',message:'temporal_window_duration'});});
/** Device continuity is provenance, never a certified full checkout or timing proof. */
export function parseAndroidTemporalEnvelope(raw:unknown){
 return z.object({sequence:z.unknown(),images:z.array(z.unknown()).min(2).max(64),android:androidTemporalContextSchema}).strict().parse(raw);
}
export function validAndroidTemporalAck(value:unknown,input:{sessionId:string;cameraId:string;organizationId:string;captureSessionId:string;submissionSha256:string}){
 const p=z.object({ok:z.literal(true),status:z.literal('queued'),sessionId:uuid,acceptedCameraId:uuid,organizationId:uuid,captureSessionId:uuid,submissionSha256:z.string().regex(/^[a-f0-9]{64}$/),durable:z.literal(true)}).safeParse(value);
 const {cameraId,...expected}=input;
 return p.success&&Object.entries({...expected,acceptedCameraId:cameraId}).every(([key,value])=>p.data[key as keyof typeof p.data]===value);
}

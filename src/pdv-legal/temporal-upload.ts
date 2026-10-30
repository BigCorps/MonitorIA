import {createHash} from "node:crypto";
import {z} from "zod";
import type {SupabaseClient} from "@supabase/supabase-js";
const id=z.string().uuid(),sha=z.string().regex(/^[a-f0-9]{64}$/),pts=z.number().finite().min(-1e12).max(1e12),instant=z.string().datetime({offset:true});
const anchorSchema=z.object({sourcePtsMs:pts,measuredUtc:instant,measurementUncertaintyMs:z.number().min(0).max(1000),maxDriftPpm:z.number().min(0).max(200),calibrationId:id,validUntilUtc:instant,origin:z.literal("measured_calibrated_clock")}).strict();
const proofSchema=z.object({version:z.literal(1),mediaSha256:sha,runId:id,anchor:anchorSchema.nullable(),mapping:z.array(z.object({sourcePtsMs:pts,outputPtsMs:pts}).strict()).min(2).max(12000),gaps:z.array(z.object({sourceFromMs:pts,sourceToMs:pts}).strict()).max(12000),discontinuities:z.array(z.object({sourcePtsMs:pts,reason:z.enum(["restart","pts_jump","clock_jump"])}).strict()).max(12000)}).strict();
/** Safe to expose as an OPTIONAL completion field. Parsing is not verification. */
export const boundedTemporalProvenanceSchema=proofSchema.superRefine((value,ctx)=>{
 if(Buffer.byteLength(JSON.stringify(value),"utf8")>128*1024)ctx.addIssue({code:"custom",message:"temporal_provenance_limit"});
});
const scopeSchema=z.object({organizationId:id,cameraId:id,requestId:id,assetId:id,mediaSha256:sha,runId:id,outputStartPtsMs:pts,outputEndPtsMs:pts,maxMappingGapMs:z.number().positive().max(1000),maxUncertaintyMs:z.number().min(0).max(1000)}).strict();
const uploadSchema=z.object({version:z.literal(1),organizationId:id,cameraId:id,requestId:id,assetId:id,provenance:boundedTemporalProvenanceSchema}).strict();
const calibrationSchema=z.object({organizationId:id,cameraId:id,runId:id,approved:z.literal(true),revoked:z.literal(false),anchor:anchorSchema}).strict();
export type TemporalUploadScope=z.infer<typeof scopeSchema>;
/** This must be loaded from a server-authorized measurement record. Never take
 * approved/revoked/anchor from the upload, camera config or user_metadata. */
export type ApprovedTemporalAnchor=z.infer<typeof calibrationSchema>;
export type PendingTemporalEvidence=Readonly<{id:string;organization_id:string;calibration_id:string;asset_id:string;sha256:string;first_frame_at:string;approved:false;approval_reference:null}>;
/** Native timing-provenance v1 server counterpart. The caller authenticates the
 * Agent, authorizes request/asset/tenant and probes actual output PTS first.
 * Matching metadata alone does not prove that a camera's calibration is true. */
export function validateTemporalUpload(raw:unknown,scope:TemporalUploadScope,authorizedCalibration:ApprovedTemporalAnchor):PendingTemporalEvidence {
 try{
  const text=JSON.stringify(raw);if(!text||Buffer.byteLength(text)>256*1024)throw new Error();
  const s=scopeSchema.parse(scope),c=calibrationSchema.parse(authorizedCalibration),u=uploadSchema.parse(raw),p=u.provenance;
  if(s.outputEndPtsMs<=s.outputStartPtsMs||s.outputEndPtsMs-s.outputStartPtsMs>310000)throw new Error();
  if(u.organizationId!==s.organizationId||u.cameraId!==s.cameraId||u.requestId!==s.requestId||u.assetId!==s.assetId||
    p.mediaSha256!==s.mediaSha256||p.runId!==s.runId||c.organizationId!==s.organizationId||c.cameraId!==s.cameraId||c.runId!==s.runId||!p.anchor)throw new Error();
  const a=p.anchor,known=c.anchor;
  if(a.sourcePtsMs!==known.sourcePtsMs||Date.parse(a.measuredUtc)!==Date.parse(known.measuredUtc)||a.measurementUncertaintyMs!==known.measurementUncertaintyMs||a.maxDriftPpm!==known.maxDriftPpm||a.calibrationId!==known.calibrationId||Date.parse(a.validUntilUtc)!==Date.parse(known.validUntilUtc))throw new Error();
  const utc=Date.parse(known.measuredUtc),until=Date.parse(known.validUntilUtc);
  if(until<=utc||until-utc>86400000)throw new Error();
  const first=p.mapping[0]!,last=p.mapping[p.mapping.length-1]!;
  if(first.outputPtsMs>s.outputStartPtsMs||last.outputPtsMs<s.outputEndPtsMs)throw new Error();
  for(let i=1;i<p.mapping.length;i++){
   const l=p.mapping[i-1]!,r=p.mapping[i]!,ds=r.sourcePtsMs-l.sourcePtsMs,dt=r.outputPtsMs-l.outputPtsMs;
   if(ds<=0||dt<=0||Math.abs(ds-dt)>2+dt*known.maxDriftPpm/1e6)throw new Error();
   if(r.outputPtsMs>s.outputStartPtsMs&&l.outputPtsMs<s.outputEndPtsMs&&dt>s.maxMappingGapMs)throw new Error();
  }
  const sourceAt=(out:number)=>{for(let i=1;i<p.mapping.length;i++){const l=p.mapping[i-1]!,r=p.mapping[i]!;if(out>=l.outputPtsMs&&out<=r.outputPtsMs)return l.sourcePtsMs+(out-l.outputPtsMs)*(r.sourcePtsMs-l.sourcePtsMs)/(r.outputPtsMs-l.outputPtsMs);}throw new Error();};
  const start=sourceAt(s.outputStartPtsMs),end=sourceAt(s.outputEndPtsMs);
  for(const g of p.gaps)if(g.sourceToMs<=g.sourceFromMs||g.sourceToMs>start&&g.sourceFromMs<end)throw new Error();
  for(const d of p.discontinuities)if(d.sourcePtsMs>=start&&d.sourcePtsMs<=end)throw new Error();
  const firstUtc=utc+start-known.sourcePtsMs,lastUtc=utc+end-known.sourcePtsMs;
  const uncertainty=known.measurementUncertaintyMs+2+Math.max(Math.abs(start-known.sourcePtsMs),Math.abs(end-known.sourcePtsMs))*known.maxDriftPpm/1e6;
  if(firstUtc<utc||lastUtc>until||Math.ceil(uncertainty)>s.maxUncertaintyMs)throw new Error();
  const firstFrameAt=new Date(firstUtc).toISOString();
  const digest=createHash("sha256").update([s.organizationId,s.assetId,s.mediaSha256,known.calibrationId,firstFrameAt].join(":")).digest("hex");
  const uuid=`${digest.slice(0,8)}-${digest.slice(8,12)}-5${digest.slice(13,16)}-a${digest.slice(17,20)}-${digest.slice(20,32)}`;
  return {id:uuid,organization_id:s.organizationId,calibration_id:known.calibrationId,asset_id:s.assetId,sha256:s.mediaSha256,first_frame_at:firstFrameAt,approved:false,approval_reference:null};
 }catch{throw new Error("pdv_temporal_upload_rejected");}
}
/** Service-side only. Stores an unapproved candidate, never an automatic grant.
 * Existing calibration/timing RLS and operational approval remain in force. */
export async function persistPendingTemporalUpload(admin:SupabaseClient,raw:unknown,scope:TemporalUploadScope,calibration:ApprovedTemporalAnchor):Promise<{status:"stored";id:string}>{
 const row=validateTemporalUpload(raw,scope,calibration);
 const result=await admin.from("pdv_visual_evidence_timings").upsert(row,{onConflict:"id",ignoreDuplicates:true});
 if(result.error)throw new Error("pdv_temporal_upload_unavailable");
 return {status:"stored",id:row.id};
}

/** Never carry a previous media proof into a completion/retry for other bytes. */
export function temporalCompletionMetadata(previous:unknown,proof:unknown,mediaSha256:string|null,enabled:boolean){
 const base:Record<string,unknown>=previous&&typeof previous==="object"&&!Array.isArray(previous)?{...previous}:{};
 delete base.integrationTimingStatus;delete base.integrationTimingProvenance;
 if(!enabled)return base;
 const parsed=boundedTemporalProvenanceSchema.safeParse(proof);
 if(!parsed.success||parsed.data.mediaSha256!==mediaSha256)return base;
 return {...base,integrationTimingStatus:"reported_unverified",integrationTimingProvenance:parsed.data};
}

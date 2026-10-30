import {visualJobSpecSchema,visualJobSpecDigest,type VisualJobSpec} from "./visual-job-spec";
import {sanitizeVisualResult} from "./visual-result";
import type {VisualJob,VisualQueueRpc} from "./visual-queue";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Internal privileged adapter. No authorization is conferred by a spec. */
export function makeVisualStorage(rpc:VisualQueueRpc,organizationId:string){
 if(!uuid.test(organizationId))throw new Error("pdv_visual_scope_invalid");
 async function call(name:string,args:Record<string,unknown>){const r=await rpc(name,{...args,p_org:organizationId});if(r.error)throw new Error("pdv_visual_storage_unavailable");return r.data;}
 async function loadSpec(job:VisualJob):Promise<VisualJobSpec|null>{
  if(!uuid.test(job.jobId)||!uuid.test(job.token))throw new Error("pdv_visual_job_invalid");
  const value=await call("pdv_visual_load_spec",{p_job:job.jobId,p_token:job.token});
  if(value===null)return null;
  const spec=visualJobSpecSchema.parse(value);
  if(spec.organizationId!==organizationId||spec.sessionId!==job.sessionId||spec.cameraId!==job.cameraId||visualJobSpecDigest(spec)!==job.inputDigest)throw new Error("pdv_visual_spec_mismatch");
  return spec;
 }
 return {
  async enqueueSpec(raw:unknown,revision:number,deadline:string):Promise<string|null>{
   const spec=visualJobSpecSchema.parse(raw),digest=visualJobSpecDigest(spec);
   if(spec.organizationId!==organizationId||!Number.isInteger(revision)||revision<1||revision>1000||!/(?:Z|[+-]\d{2}:\d{2})$/.test(deadline)||!Number.isFinite(Date.parse(deadline)))throw new Error("pdv_visual_job_invalid");
   const data=await call("pdv_visual_enqueue_spec",{p_session:spec.sessionId,p_camera:spec.cameraId,p_revision:revision,p_digest:digest,p_deadline:deadline,p_spec:spec});
   if(data===null)return null;if(typeof data!=="string"||!uuid.test(data))throw new Error("pdv_visual_storage_response_invalid");return data;
  },loadSpec,
  async commitResult(job:VisualJob,raw:unknown):Promise<boolean>{
   const spec=await loadSpec(job);if(!spec)return false;
   const result=sanitizeVisualResult(raw,{...spec,evidenceIds:spec.clips.map(c=>c.assetId)});
   const data=await call("pdv_visual_commit_result",{p_job:job.jobId,p_token:job.token,p_result:result});
   if(typeof data!=="boolean")throw new Error("pdv_visual_storage_response_invalid");return data;
  },
 };
}

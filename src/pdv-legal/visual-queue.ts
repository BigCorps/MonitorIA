/** Acesso interno à fila visual. O chamador deve validar tenant, câmera,
 * permissão, consentimento e evidências antes de solicitar qualquer trabalho. */
export type VisualQueueRpc=(name:string,args:Record<string,unknown>)=>Promise<{data:unknown;error:unknown}>;
export type VisualJob=Readonly<{jobId:string;token:string;sessionId:string;cameraId:string;inputDigest:string;deadline:string}>;
export type VisualFinishReason="video_gap"|"clock_uncertainty"|"model_not_homologated"|"processing_failed"|"deadline";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso=(v:unknown):v is string=>typeof v==="string"&&/(?:Z|[+-]\d{2}:\d{2})$/i.test(v)&&Number.isFinite(Date.parse(v));
function safeId(v:unknown):v is string{return typeof v==="string"&&uuid.test(v);}
export function makeVisualQueue(rpc:VisualQueueRpc,organizationId:string){
  if(!safeId(organizationId))throw new Error("pdv_visual_scope_invalid");
  async function call(name:string,args:Record<string,unknown>){
    const result=await rpc(name,{p_org:organizationId,...args});
    if(result.error)throw new Error("pdv_visual_queue_unavailable");
    return result.data;
  }
  return {
    async retry(jobId:string,token:string):Promise<boolean>{
      if(!safeId(jobId)||!safeId(token))throw new Error("pdv_visual_result_invalid");
      const data=await call("pdv_visual_retry",{p_job:jobId,p_token:token});
      if(typeof data!=="boolean")throw new Error("pdv_visual_queue_response_invalid");return data;
    },
    async enqueue(input:{sessionId:string;cameraId:string;revision:number;inputDigest:string;deadline:string}):Promise<string|null>{
      if(!safeId(input.sessionId)||!safeId(input.cameraId)||!Number.isInteger(input.revision)||input.revision<1||input.revision>1000||
         !/^[a-f0-9]{64}$/.test(input.inputDigest)||!iso(input.deadline))throw new Error("pdv_visual_job_invalid");
      const data=await call("pdv_visual_enqueue",{p_session:input.sessionId,p_camera:input.cameraId,p_revision:input.revision,p_digest:input.inputDigest,p_deadline:input.deadline});
      if(data===null)return null;
      if(!safeId(data))throw new Error("pdv_visual_queue_response_invalid");return data;
    },
    async claim(leaseSeconds=150):Promise<VisualJob|null>{
      if(!Number.isInteger(leaseSeconds)||leaseSeconds<30||leaseSeconds>300)throw new Error("pdv_visual_lease_invalid");
      const data=await call("pdv_visual_claim",{p_lease_seconds:leaseSeconds});
      if(!Array.isArray(data)||data.length>1)throw new Error("pdv_visual_queue_response_invalid");
      if(!data.length)return null;
      const row=data[0] as Record<string,unknown>;
      if(!row||!safeId(row.job_id)||!safeId(row.token)||!safeId(row.session_id)||!safeId(row.camera_id)||
         typeof row.input_digest!=="string"||!/^[a-f0-9]{64}$/.test(row.input_digest)||!iso(row.deadline))
        throw new Error("pdv_visual_queue_response_invalid");
      return {jobId:row.job_id,token:row.token,sessionId:row.session_id,cameraId:row.camera_id,inputDigest:row.input_digest,deadline:row.deadline};
    },
    async finish(jobId:string,token:string,reason:VisualFinishReason):Promise<boolean>{
      if(!safeId(jobId)||!safeId(token)||!["video_gap","clock_uncertainty","model_not_homologated","processing_failed","deadline"].includes(reason))throw new Error("pdv_visual_result_invalid");
      const data=await call("pdv_visual_finish",{p_job:jobId,p_token:token,p_reason:reason});
      if(typeof data!=="boolean")throw new Error("pdv_visual_queue_response_invalid");return data;
    },
  };
}

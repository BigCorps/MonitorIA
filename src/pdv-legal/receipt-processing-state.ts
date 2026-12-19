import {ONII_SHARED_CONTEXT_CODE} from "../pdv/onii-archive-plan";
/** One lifecycle contract for fiscal sale presentation, independent of ERP
 * and model. Eligibility is based on actual durable queue work, not whether
 * an intermediate model returned a count. */
type Profile={enabled?:unknown;mode?:unknown;cameraId?:unknown;moduleId?:unknown;effectiveFrom?:unknown;version?:unknown};
type Metadata={pdvCountingProfile?:Profile;pdvAdaptiveVideoSampling?:Profile}|null|undefined;
const uuid=/^[a-f0-9-]{36}$/i;
export function receiptRecoveryScope(metadata:Metadata,env:Readonly<Record<string,string|undefined>>=process.env){
 if(env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||env.PDV_SALE_CLIPS_ENABLED!=="true"||env.PDV_TEMPORAL_API_ENABLED!=="true")return null;
 const p=metadata?.pdvCountingProfile;
 if(!p||p.enabled!==true||p.mode!=="continuous_passage_v1"||typeof p.cameraId!=="string"||!uuid.test(p.cameraId)||typeof p.moduleId!=="string"||!uuid.test(p.moduleId)||typeof p.effectiveFrom!=="string"||!Number.isFinite(Date.parse(p.effectiveFrom)))return null;
 const a=metadata?.pdvAdaptiveVideoSampling;
 const from=a?.version===1&&a.enabled===true&&a.cameraId===p.cameraId&&a.moduleId===p.moduleId&&typeof a.effectiveFrom==="string"&&Number.isFinite(Date.parse(a.effectiveFrom))?new Date(Math.max(Date.parse(p.effectiveFrom),Date.parse(a.effectiveFrom))).toISOString():p.effectiveFrom;
 return {cameraId:p.cameraId,moduleId:p.moduleId,from};
}
type Part={error_code?:string|null;status:string;analysis_state:string;visual_submitted:boolean;content_sha256:string|null;camera_id:string;local_module_id:string|null;requested_start_at:string;requested_end_at:string;actual_duration_seconds:number|string|null;expires_at:string};
export function receiptRecoveryPending(p:Part,scope:ReturnType<typeof receiptRecoveryScope>,now:number){
 const start=Date.parse(p.requested_start_at),duration=Date.parse(p.requested_end_at)-start;
 return p.error_code!==ONII_SHARED_CONTEXT_CODE&&!!scope&&p.camera_id===scope.cameraId&&p.local_module_id===scope.moduleId&&p.status==="ready"&&!p.visual_submitted&&/^[a-f0-9]{64}$/.test(p.content_sha256??"")&&start>=Date.parse(scope.from)&&duration>=1000&&duration<=180000&&(p.actual_duration_seconds===null||Number(p.actual_duration_seconds)>=1)&&Date.parse(p.expires_at)>now;
}
export function receiptPartProcessing(p:Part,scope:ReturnType<typeof receiptRecoveryScope>,now:number,recent:boolean){
 if(Date.parse(p.expires_at)<=now)return false;
 if(receiptRecoveryPending(p,scope,now))return true;
 if(!recent)return false;
 return ["pending","claimed","retry"].includes(p.status)||p.status==="ready"&&p.analysis_state==="pending";
}
type Review={state:string;hash:string;finished:string|null};
type Session={state:string;expires_at:string};
export function receiptReviewPending(p:Part,run:Review|undefined,session:Session|undefined,options:{expected:boolean;readFailed:boolean;recent:boolean;now:number}){
 if(p.status!=="ready"||p.analysis_state!=="analyzed"||!p.visual_submitted||!p.content_sha256)return false;
 if(run&&run.hash===p.content_sha256){
  // A completed failed attempt is terminal too. Never infer work from null count.
  return run.state==="running"&&!run.finished&&Date.parse(p.expires_at)>options.now&&options.recent;
 }
 if(!options.expected||!options.recent)return false;
 if(options.readFailed)return true;
 return !!session&&session.state==="done"&&Date.parse(session.expires_at)>options.now+90000;
}

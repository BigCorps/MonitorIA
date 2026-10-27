import {createHash} from "node:crypto";
import {pilotManifestSchema} from "./pilot-manifest";
import {makeVisualQueue,type VisualQueueRpc,type VisualJob,type VisualFinishReason} from "./visual-queue";

/** O resolvedor é confiável, server-side e deve revalidar consentimento,
 * organização, vínculo, retenção e acesso a cada clipe imediatamente antes
 * de entregar o manifesto. Nunca aceitar caminhos fornecidos pelo navegador. */
export type VisualWorkerDependencies=Readonly<{
  rpc:VisualQueueRpc;
  organizationId:string;
  enabled:boolean;
  resolveAuthorized:(job:VisualJob)=>Promise<unknown|null>;
  process:(manifest:unknown,deadline:string)=>Promise<unknown>;
}>;
export type VisualWorkerOutcome=Readonly<{status:"off"|"idle"|"recorded"|"lease_lost"|"unavailable"}>;

/** Serialização estável utilizada no cálculo do digest de um manifesto. */
export function canonicalVisualJson(value:unknown):string{
  if(value===null||typeof value==="boolean"||typeof value==="string")return JSON.stringify(value);
  if(typeof value==="number"&&Number.isFinite(value))return JSON.stringify(value);
  if(Array.isArray(value))return `[${value.map(canonicalVisualJson).join(",")}]`;
  if(value&&typeof value==="object"){
    const record=value as Record<string,unknown>;
    return `{${Object.keys(record).sort().map(k=>`${JSON.stringify(k)}:${canonicalVisualJson(record[k])}`).join(",")}}`;
  }
  throw new Error("pdv_visual_manifest_invalid");
}
export function visualManifestDigest(value:unknown):string{
  return createHash("sha256").update(canonicalVisualJson(value)).digest("hex");
}
const reasons=new Set<VisualFinishReason>(["video_gap","clock_uncertainty","model_not_homologated","processing_failed","deadline"]);

/** Uma iteração sem cron próprio. Nunca recebe segredos ou vídeo no resultado. */
export async function runVisualWorkerOnce(deps:VisualWorkerDependencies):Promise<VisualWorkerOutcome>{
  if(!deps.enabled)return {status:"off"};
  const queue=makeVisualQueue(deps.rpc,deps.organizationId);
  let job:VisualJob|null;
  try{job=await queue.claim(150);}catch{return {status:"unavailable"};}
  if(!job)return {status:"idle"};
  let reason:VisualFinishReason="processing_failed";
  try{
    const raw=await deps.resolveAuthorized(job);
    const parsed=pilotManifestSchema.safeParse(raw);
    if(!parsed.success||parsed.data.organizationId!==deps.organizationId||parsed.data.sessionId!==job.sessionId||
       parsed.data.cameraId!==job.cameraId||Date.parse(parsed.data.deadline)!==Date.parse(job.deadline)||visualManifestDigest(parsed.data)!==job.inputDigest)
      throw new Error("pdv_visual_manifest_rejected");
    if(Date.parse(job.deadline)<=Date.now())reason="deadline";
    else {
      const value=await deps.process(parsed.data,job.deadline);
      if(!value||typeof value!=="object")throw new Error("pdv_visual_output_invalid");
      const result=value as {status?:unknown;reason?:unknown};
      if(result.status!=="inconclusive"||typeof result.reason!=="string")throw new Error("pdv_visual_output_invalid");
      reason=reasons.has(result.reason as VisualFinishReason)?result.reason as VisualFinishReason:"processing_failed";
    }
  }catch{/* Não registrar dados privados, caminhos ou erros do fornecedor. */}
  try{return {status:await queue.finish(job.jobId,job.token,reason)?"recorded":"lease_lost"};}
  catch{return {status:"unavailable"};}
}

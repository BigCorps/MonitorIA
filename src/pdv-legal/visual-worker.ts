import {sanitizeVisualResult} from "./visual-result";
import {createHash} from "node:crypto";
import {visualJobSpecSchema,visualJobSpecDigest,hydrateVisualJobSpec} from "./visual-job-spec";
import {makeVisualQueue,type VisualQueueRpc,type VisualJob,type VisualFinishReason} from "./visual-queue";

/** O resolvedor é confiável, server-side e deve revalidar consentimento,
 * organização, vínculo, retenção e acesso a cada clipe imediatamente antes
 * de entregar o manifesto. Nunca aceitar caminhos fornecidos pelo navegador. */
export type VisualWorkerDependencies=Readonly<{
  rpc:VisualQueueRpc;
  organizationId:string;
  enabled:boolean;
  resolveAuthorized:(job:VisualJob)=>Promise<{spec:unknown;localEvidence:readonly {assetId:string;sha256:string;filePath:string}[]}|null>;
  /** Must await complete process-group shutdown before rejecting. */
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
    // Falha operacional agenda retry com fencing; o limite persistente
    // de tentativas permite recuperação sem marcar a sessão como concluída.
    let raw:Awaited<ReturnType<VisualWorkerDependencies["resolveAuthorized"]>>;
    try{raw=await deps.resolveAuthorized(job);}catch{try{await queue.retry(job.jobId,job.token);}catch{}return {status:"unavailable"};}
    const parsed=visualJobSpecSchema.safeParse(raw?.spec);
    if(!parsed.success||parsed.data.organizationId!==deps.organizationId||parsed.data.sessionId!==job.sessionId||
       parsed.data.cameraId!==job.cameraId||visualJobSpecDigest(parsed.data)!==job.inputDigest)
      throw new Error("pdv_visual_manifest_rejected");
    const manifest=hydrateVisualJobSpec(parsed.data,raw!.localEvidence,job.deadline);
    if(Date.parse(job.deadline)<=Date.now())reason="deadline";
    else {
      let value:unknown;
      try{value=await deps.process(manifest,job.deadline);}catch{try{await queue.retry(job.jobId,job.token);}catch{}return {status:"unavailable"};}
      const result=sanitizeVisualResult(value,{...parsed.data,evidenceIds:parsed.data.clips.map(c=>c.assetId)});
      reason=reasons.has(result.reason as VisualFinishReason)?result.reason as VisualFinishReason:"processing_failed";
    }
  }catch{/* Não registrar dados privados, caminhos ou erros do fornecedor. */}
  try{return {status:await queue.finish(job.jobId,job.token,reason)?"recorded":"lease_lost"};}
  catch{return {status:"unavailable"};}
}

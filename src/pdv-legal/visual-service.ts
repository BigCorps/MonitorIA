import {createHash} from "node:crypto";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {makeVisualQueue,type VisualJob,type VisualQueueRpc} from "./visual-queue";
import {visualJobSpecDigest,hydrateVisualJobSpec,type VisualJobSpec} from "./visual-job-spec";
import {sanitizeVisualResult} from "./visual-result";
import {processPdvManifestSupervised} from "../../scripts/pdv/supervised-process";
export type VisualServiceDependencies={
 enabled:boolean;organizationId:string;modelPath:string;rpc:VisualQueueRpc;
 storage:{loadSpec(job:VisualJob):Promise<VisualJobSpec|null>;commitResult(job:VisualJob,raw:unknown):Promise<boolean>};
 /** Must check active organization/binding/rights/retention and exact asset scope.
  * Returns a bounded stream from private storage; never takes URL from a job. */
 openAuthorizedEvidence(spec:VisualJobSpec,assetId:string,signal:AbortSignal):Promise<AsyncIterable<Uint8Array>|null>;
 process?:typeof processPdvManifestSupervised;
};
export async function runVisualServiceOnce(deps:VisualServiceDependencies){
 if(!deps.enabled)return {status:"off" as const};
 const queue=makeVisualQueue(deps.rpc,deps.organizationId);
 const job=await queue.claim(150);if(!job)return {status:"idle" as const};
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),20000);
 let folder:string|undefined;
 try{
  const spec=await deps.storage.loadSpec(job);
  if(!spec||spec.organizationId!==deps.organizationId||spec.sessionId!==job.sessionId||spec.cameraId!==job.cameraId||visualJobSpecDigest(spec)!==job.inputDigest)
    throw new Error("pdv_service_scope");
  folder=await mkdtemp(join(tmpdir(),"pdv-service-"));
  const evidence:{assetId:string;sha256:string;filePath:string}[]=[];
  let total=0;
  for(const clip of spec.clips){
   if(controller.signal.aborted)throw new Error("pdv_service_timeout");
   const stream=await deps.openAuthorizedEvidence(spec,clip.assetId,controller.signal);
   if(!stream)throw new Error("pdv_service_denied");
   const chunks:Buffer[]=[];let bytes=0;
   for await(const chunk of stream){
    if(controller.signal.aborted)throw new Error("pdv_service_timeout");
    bytes+=chunk.length;total+=chunk.length;
    if(bytes>100*1024*1024||total>200*1024*1024)throw new Error("pdv_service_limit");
    chunks.push(Buffer.from(chunk));
   }
   const content=Buffer.concat(chunks);
   if(!bytes||createHash("sha256").update(content).digest("hex")!==clip.sha256)throw new Error("pdv_service_digest");
   const filePath=join(folder,`${clip.assetId}.mp4`);
   await writeFile(filePath,content,{mode:0o600});evidence.push({assetId:clip.assetId,sha256:clip.sha256,filePath});
  }
  const stillAuthorized=await deps.storage.loadSpec(job);
  if(!stillAuthorized||visualJobSpecDigest(stillAuthorized)!==job.inputDigest)throw new Error("pdv_service_revoked");
  clearTimeout(timer);
  if(controller.signal.aborted)throw new Error("pdv_service_timeout");
  const manifest=hydrateVisualJobSpec(spec,evidence,job.deadline);
  const output=await (deps.process??processPdvManifestSupervised)(manifest,job.deadline,deps.modelPath);
  const safe=sanitizeVisualResult(output,{...spec,evidenceIds:spec.clips.map(c=>c.assetId)});
  return {status:await deps.storage.commitResult(job,safe)?"recorded" as const:"lease_lost" as const};
 }catch{
  await queue.retry(job.jobId,job.token).catch(()=>false);
  return {status:"unavailable" as const};
 }finally{clearTimeout(timer);controller.abort();if(folder)await rm(folder,{recursive:true,force:true});}
}

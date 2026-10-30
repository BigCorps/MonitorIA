import {z} from "zod";
import {pilotManifestSchema} from "./pilot-manifest";
import {createVisualJobSpec} from "./visual-job-spec";
import {makeVisualStorage} from "./visual-storage";
import type {VisualQueueRpc} from "./visual-queue";
const instant=z.string().datetime({offset:true});
/** This is an internal candidate from trusted discovery, never a browser payload.
 * Field assertions do not create authorization or prove clock/clip calibration. */
const candidateSchema=z.object({
 revision:z.number().int().min(1).max(1000),manifest:pilotManifestSchema,
 calibration:z.object({source:z.literal("measured"),measuredAt:instant,clockOffsetSeconds:z.number().min(-86400).max(86400),uncertaintyMs:z.number().min(0).max(1000)}).strict(),
 clipTimings:z.array(z.object({assetId:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/),clipStartedAt:instant,source:z.literal("observed_calibrated_pts")}).strict()).min(1).max(12),
}).strict();
export type VisualProducerDependencies=Readonly<{
 enabled:boolean;organizationId:string;rpc:VisualQueueRpc;
 /** Must check current permission/consent, tenant/camera/zone binding, retention,
  * actual PTS alignment and measured calibration. Null means not ready. */
 discoverAuthorized:()=>Promise<unknown|null>;
 now?:()=>number;
}>;
export type VisualProducerOutcome=Readonly<{status:"off"|"not_ready"|"queued"|"unavailable";jobId?:string}>;

export async function enqueueAuthorizedVisualCandidate(deps:VisualProducerDependencies):Promise<VisualProducerOutcome>{
 if(!deps.enabled)return {status:"off"};
 try{
  const raw=await deps.discoverAuthorized();if(raw===null)return {status:"not_ready"};
  const candidate=candidateSchema.safeParse(raw);if(!candidate.success)return {status:"not_ready"};
  const {manifest,calibration,clipTimings,revision}=candidate.data;
  const now=(deps.now??Date.now)(),measured=Date.parse(calibration.measuredAt),deadline=Date.parse(manifest.deadline);
  if(!Number.isFinite(now)||manifest.organizationId!==deps.organizationId||measured>now||now-measured>86400_000||
     manifest.clockOffsetSeconds!==calibration.clockOffsetSeconds||manifest.clockUncertaintyMs!==calibration.uncertaintyMs||
     deadline<=now||deadline>now+86400_000)return {status:"not_ready"};
  const spec=createVisualJobSpec(manifest,clipTimings.map(({source:_,...timing})=>timing));
  const storage=makeVisualStorage(deps.rpc,deps.organizationId);
  const jobId=await storage.enqueueSpec(spec,revision,manifest.deadline);
  return jobId?{status:"queued",jobId}:{status:"not_ready"};
 }catch{return {status:"unavailable"};}
}

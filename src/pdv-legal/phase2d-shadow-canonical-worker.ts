import type {KeyObject} from "node:crypto";
import {runPhase2dShadowWorker} from "./phase2d-shadow-worker";
import {inspectPdvUploadedVideo} from "./uploaded-video-integrity";
import {extractSaleDisplayFrames} from "./recovered-video-frames";

// Explicit invocation only. Not a VM service or scheduler; a deployment and
// resource-limited launcher require separate authorization and homologation.
// Canonical extraction uses temporary files: require a private, bounded TMPDIR
// (prefer tmpfs), cleanup on process exit and supervisor cleanup after SIGKILL.
export const runCanonicalPhase2dShadowWorker=(jobId:string,key:KeyObject)=>runPhase2dShadowWorker(jobId,key,{
 fetch,inspect:inspectPdvUploadedVideo,extract:extractSaleDisplayFrames,
});

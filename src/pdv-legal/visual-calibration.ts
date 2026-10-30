import {z} from "zod";
import type {VisualQueueRpc} from "./visual-queue";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const response=z.object({calibration:z.object({source:z.literal("measured"),measuredAt:z.string().datetime({offset:true}),clockOffsetSeconds:z.number().min(-86400).max(86400),uncertaintyMs:z.number().min(0).max(1000)}).strict(),direction:z.enum(["left-to-right","right-to-left","top-to-bottom","bottom-to-top"]),clipTimings:z.array(z.object({assetId:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/),clipStartedAt:z.string().datetime({offset:true}),source:z.literal("observed_calibrated_pts")}).strict()).min(1).max(12)}).strict();
export type ApprovedVisualCalibration=z.infer<typeof response>;
/** Privileged read adapter; approval must be recorded separately from real measurements. */
export function makeVisualCalibration(rpc:VisualQueueRpc,organizationId:string){
 if(!uuid.test(organizationId))throw new Error("pdv_visual_scope_invalid");
 return {async load(cameraId:string,zoneId:string,branchId:string,terminalId:string,assetIds:readonly string[]):Promise<ApprovedVisualCalibration|null>{
  if(!uuid.test(cameraId)||!uuid.test(zoneId)||!/^[1-9]\d{0,9}$/.test(branchId)||!/^[A-F0-9]{12}$/.test(terminalId)||assetIds.length<1||assetIds.length>12||new Set(assetIds).size!==assetIds.length||assetIds.some(a=>!uuid.test(a)))throw new Error("pdv_visual_calibration_scope_invalid");
  const result=await rpc("pdv_visual_load_calibration",{p_org:organizationId,p_camera:cameraId,p_zone:zoneId,p_branch:branchId,p_terminal:terminalId,p_assets:[...assetIds]});
  if(result.error)throw new Error("pdv_visual_calibration_unavailable");if(result.data===null)return null;
  const parsed=response.safeParse(result.data);if(!parsed.success)throw new Error("pdv_visual_calibration_response_invalid");
  if(parsed.data.clipTimings.length!==assetIds.length||new Set(parsed.data.clipTimings.map(c=>c.assetId)).size!==assetIds.length||parsed.data.clipTimings.some(c=>!assetIds.includes(c.assetId)))throw new Error("pdv_visual_calibration_response_invalid");
  return parsed.data;
 }};
}

import {authorizeIntegrationCapture} from "./authorization.js";
import {inspectCalibratedMedia} from "./capture-recorder.js";
/** Called only for a camera entry from authenticated server configuration.
 * This reports observed PTS; it never approves an absolute capture anchor. */
export async function integrationClipInspection(input:{enabled:boolean;assignment:unknown;cameraId:string;filePath:string;runId:string;mediaSha256:string}){
 if(!input.enabled||!input.assignment||typeof input.assignment!=="object")return null;
 const a=input.assignment as Record<string,unknown>;
 if(typeof a.organizationId!=="string"||typeof a.zoneId!=="string"||typeof a.branchId!=="string"||typeof a.terminalId!=="string"||typeof a.maxGapMs!=="number")return null;
 const authorization=authorizeIntegrationCapture({enabled:true,authenticatedAssignment:a,
  expected:{organizationId:a.organizationId,cameraId:input.cameraId,zoneId:a.zoneId,branchId:a.branchId,terminalId:a.terminalId},
  source:{temporalVideo:true,maximumGapMs:a.maxGapMs}});
 if(!authorization.allowed)return null;
 try{
  const result=await inspectCalibratedMedia({filePath:input.filePath,runId:input.runId,anchor:null,maxUncertaintyMs:1000,maxMappingGapMs:authorization.assignment.maxGapMs});
  if(result.mediaSha256!==input.mediaSha256||Buffer.byteLength(JSON.stringify(result.provenance))>128*1024)return null;
  return result.provenance;
 }catch{return null;}
}

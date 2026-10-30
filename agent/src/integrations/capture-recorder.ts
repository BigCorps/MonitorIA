import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,realpath,rm,stat,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {isAbsolute,join} from "node:path";
import {resolveFfprobe} from "../discovery/binaries.js";
import {assessIntegrationTiming,type IntegrationTimingProvenanceV1,type TimingAssessment} from "./timing-provenance.js";
const exec=promisify(execFile);
export type MeasuredMediaAnchor=Readonly<{
 mediaSha256:string;
 /** PTS of the independently observed visual timing reference in THIS media. */
 framePtsMs:number;
 measuredUtc:string;measurementUncertaintyMs:number;maxDriftPpm:number;
 calibrationId:string;validUntilUtc:string;
}>;
export type InspectedTemporalMedia=Readonly<{
 mediaSha256:string;frameCount:number;firstPtsMs:number;lastPtsMs:number;
 provenance:IntegrationTimingProvenanceV1;assessment:TimingAssessment;
}>;
/** Inspect real decoded frame timestamps from an authorized local MP4.
 * This is NOT an RTSP recorder and cannot transfer an anchor across a remux or
 * transcode. An explicit visual reference is bound to the exact inspected hash.
 * Identity mapping below refers only to the same immutable media PTS domain. */
export async function inspectCalibratedMedia(input:Readonly<{
 filePath:string;runId:string;anchor:MeasuredMediaAnchor|null;
 maxUncertaintyMs:number;maxMappingGapMs:number;
}>):Promise<InspectedTemporalMedia>{
 try{return await inspectMedia(input);}
 catch(error){
  if(error instanceof Error&&/^integration_media_[a-z_]+$/.test(error.message))throw error;
  throw new Error("integration_media_unavailable");
 }
}
async function inspectMedia(input:Readonly<{
 filePath:string;runId:string;anchor:MeasuredMediaAnchor|null;
 maxUncertaintyMs:number;maxMappingGapMs:number;
}>):Promise<InspectedTemporalMedia>{
 if(!isAbsolute(input.filePath)||!/^[a-f0-9-]{36}$/i.test(input.runId)||
    !Number.isFinite(input.maxUncertaintyMs)||input.maxUncertaintyMs<0||input.maxUncertaintyMs>1000||
    !Number.isFinite(input.maxMappingGapMs)||input.maxMappingGapMs<=0||input.maxMappingGapMs>1000)
  throw new Error("integration_media_input_invalid");
 const path=await realpath(input.filePath),info=await stat(path);
 if(!info.isFile()||info.size<=0||info.size>100*1024*1024)throw new Error("integration_media_size_invalid");
 const content=await readFile(path);
 if(content.length>100*1024*1024)throw new Error("integration_media_size_invalid");
 const hash=createHash("sha256").update(content).digest("hex");
 if(input.anchor&&input.anchor.mediaSha256!==hash)throw new Error("integration_media_anchor_mismatch");
 const folder=await mkdtemp(join(tmpdir(),"monitoria-temporal-"));
 try{
  const verified=join(folder,"verified.mp4");await writeFile(verified,content,{mode:0o600});
  const ffprobe=await resolveFfprobe();
  let output:string;
  try{output=(await exec(ffprobe,["-v","error","-protocol_whitelist","file,pipe","-select_streams","v:0",
    "-show_entries","format=duration,format_name:frame=best_effort_timestamp_time","-of","json",verified],
    {timeout:30000,maxBuffer:4*1024*1024,windowsHide:true})).stdout;}
  catch{throw new Error("integration_media_probe_failed");}
  let raw:unknown;try{raw=JSON.parse(output);}catch{throw new Error("integration_media_metadata_invalid");}
  const value=raw as {format?:{duration?:unknown;format_name?:unknown};frames?:{best_effort_timestamp_time?:unknown}[]};
  const duration=Number(value?.format?.duration);
  if(typeof value?.format?.format_name!=="string"||!value.format.format_name.split(",").includes("mp4")||
    !Number.isFinite(duration)||duration<=0||duration>310||!Array.isArray(value.frames)||value.frames.length<2||value.frames.length>12000)
   throw new Error("integration_media_metadata_invalid");
  const pts=value.frames.map(frame=>typeof frame.best_effort_timestamp_time==="string"&&frame.best_effort_timestamp_time.trim()!==""?Number(frame.best_effort_timestamp_time)*1000:NaN);
  if(pts.some((p,i)=>!Number.isFinite(p)||Math.abs(p)>1e12||(i>0&&p<=pts[i-1]!)))throw new Error("integration_media_pts_invalid");
  const anchor=input.anchor;
  if(anchor&&!pts.some(p=>Math.abs(p-anchor.framePtsMs)<=0.001))throw new Error("integration_media_anchor_frame_missing");
  const provenance:IntegrationTimingProvenanceV1={version:1,mediaSha256:hash,runId:input.runId,
   anchor:anchor?{sourcePtsMs:anchor.framePtsMs,measuredUtc:anchor.measuredUtc,
    measurementUncertaintyMs:anchor.measurementUncertaintyMs,maxDriftPpm:anchor.maxDriftPpm,
    calibrationId:anchor.calibrationId,validUntilUtc:anchor.validUntilUtc,origin:"measured_calibrated_clock"}:null,
   mapping:pts.map(p=>({sourcePtsMs:p,outputPtsMs:p})),gaps:[],discontinuities:[]};
  const firstPtsMs=pts[0]!,lastPtsMs=pts[pts.length-1]!;
  return {mediaSha256:hash,frameCount:pts.length,firstPtsMs,lastPtsMs,provenance,
   assessment:assessIntegrationTiming(provenance,{mediaSha256:hash,runId:input.runId,
    outputStartPtsMs:firstPtsMs,outputEndPtsMs:lastPtsMs,maxUncertaintyMs:input.maxUncertaintyMs,maxMappingGapMs:input.maxMappingGapMs})};
 }finally{await rm(folder,{recursive:true,force:true});}
}

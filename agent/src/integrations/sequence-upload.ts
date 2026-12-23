import {authorizeIntegrationCapture,type IntegrationCaptureScope} from "./authorization.js";
import {samplePdvSequence} from "./sequence-sampler.js";
import {requestAgentJsonV102} from "../v102/api.js";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const instant=(v:string)=>/(?:Z|[+-]\d{2}:\d{2})$/i.test(v)?Date.parse(v):NaN;
export type SequenceUploadInput=Readonly<{
 enabled:boolean;authenticatedAssignment:unknown;expected:IntegrationCaptureScope;
 sessionId:string;startedAt:string;endedAt:string;filePath:string;apiBaseUrl:string;agentToken:string;
 localClaim?:Readonly<{provider:"syndata";moduleId:string;saleId:string;claimToken:string}>;
}>;
export type SequenceUploadDependencies=Readonly<{sample?:typeof samplePdvSequence;send?:typeof requestAgentJsonV102;nowMs?:()=>number}>;
/** Explicit PDV submission, separate from ordinary four-image events. Session ID
 * and clip must remain stable across retries. No provider key, RTSP or path is
 * serialized. Authenticated config is rechecked immediately before sending. */
export async function uploadPdvSequence(input:SequenceUploadInput,deps:SequenceUploadDependencies={}){
 if(!input.enabled)return {status:"off" as const};
 const now=deps.nowMs??Date.now;
 const raw=input.authenticatedAssignment as {maxGapMs?:unknown}|null;
 const maxGap=raw&&typeof raw.maxGapMs==="number"?raw.maxGapMs:NaN;
 const check=(maximumGapMs:number)=>authorizeIntegrationCapture({enabled:true,authenticatedAssignment:input.authenticatedAssignment,expected:input.expected,source:{temporalVideo:true,maximumGapMs},nowMs:now()});
 const local=input.localClaim;
 if(local?(local.provider!=="syndata"||!uuid.test(local.moduleId)||!uuid.test(local.claimToken)||!/^\d{1,120}$/.test(local.saleId)||! /^[1-9]\d{0,9}$/.test(input.expected.terminalId)):!check(maxGap).allowed)return {status:"denied" as const};
 const start=instant(input.startedAt),end=instant(input.endedAt),duration=end-start;
 if(!uuid.test(input.sessionId)||!Number.isFinite(duration)||duration<=0||duration>1800000||!input.agentToken)return {status:"invalid" as const};
 try{
  const sampled=await (deps.sample??samplePdvSequence)(input.filePath,64);
  if(sampled.frames.length<2||sampled.frames.length>64)return {status:"invalid" as const};
  let bytes=0,previous=-1;const ids=new Set<string>();
  for(const [i,f] of sampled.frames.entries()){
   const jpeg=Buffer.from(f.imageBase64,"base64");bytes+=jpeg.length;
   if(!uuid.test(f.evidenceId)||ids.has(f.evidenceId)||f.sequence!==i||!Number.isInteger(f.offsetMs)||f.offsetMs<0||f.offsetMs<=previous||f.offsetMs>duration||jpeg.length!==f.byteSize||jpeg.length>256*1024||jpeg.length<4||jpeg[0]!==255||jpeg[1]!==216||jpeg[jpeg.length-2]!==255||jpeg[jpeg.length-1]!==217||jpeg.toString("base64")!==f.imageBase64)return {status:"invalid" as const};
   ids.add(f.evidenceId);previous=f.offsetMs;
  }
  if(bytes>2500*1024)return {status:"invalid" as const};
  let gap=sampled.frames[0]!.offsetMs;for(let i=1;i<sampled.frames.length;i++)gap=Math.max(gap,sampled.frames[i]!.offsetMs-sampled.frames[i-1]!.offsetMs);
  gap=Math.max(1,gap,duration-previous);
  // Capture cadence and selected-image cadence are different. Only the
  // sampler's measured original PTS cadence can satisfy source authorization.
  // Coverage still declares the larger selected-image gap to the backend.
  const measuredSource=(sampled as unknown as {sourceMaximumGapMs?:unknown}).sourceMaximumGapMs;
  const sourceGap=typeof measuredSource==="number"&&Number.isFinite(measuredSource)&&measuredSource>0?measuredSource:gap;
  const permission=check(sourceGap);
  if(local){
   if(!Number.isFinite(sourceGap)||sourceGap<=0||sourceGap>500)return {status:"inconclusive" as const,reason:"sampling_or_authorization" as const};
  }else if(!permission.allowed){
   return permission.reason==="source_incompatible"?{status:"inconclusive" as const,reason:"sampling_or_authorization" as const}:{status:"denied" as const};
  }
  const sequence={version:local?2:1,...input.expected,terminalId:local?input.expected.terminalId:permission.allowed?permission.assignment.terminalId:input.expected.terminalId,
   ...(local?{localReceipt:{provider:local.provider,moduleId:local.moduleId,saleId:local.saleId}}:{}),sessionId:input.sessionId,startedAt:input.startedAt,endedAt:input.endedAt,
   clock:{status:"unverified",offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:false,maximumGapMs:gap},
   frames:sampled.frames.map(({evidenceId,sequence,offsetMs})=>({evidenceId,sequence,offsetMs}))};
  const body=JSON.stringify({sequence,images:sampled.frames.map(({evidenceId,imageBase64,byteSize})=>({evidenceId,imageBase64,byteSize}))});
  if(Buffer.byteLength(body)>4*1024*1024)return {status:"invalid" as const};
  const reply=await (deps.send??requestAgentJsonV102)<{ok?:boolean;status?:string}>(input.apiBaseUrl,input.agentToken,"/api/agent/pdv/sequences",{method:"POST",headers:{"Content-Type":"application/json",...(local?{"x-monitoria-pdv-claim":local.claimToken}:{})},body},90000);
  return reply?.ok===true?{status:"submitted" as const}:{status:"unavailable" as const};
 }catch{return {status:"unavailable" as const};}
}

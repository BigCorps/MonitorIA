import { withLocalVideoFrames, type LocalVideoFrame } from "./local-video-frames";
import { detectLocalObjects } from "./cpu-detector";
import { trackObjects } from "./object-tracker";
import { evaluateTrackedConference } from "./temporal-conference";
import { assessTemporalCoverage } from "./temporal-coverage";
import { compareCheckout } from "./reconciliation";
import type { PdvLegalSale } from "./contract";

import { pilotManifestSchema,type PilotManifest } from "./pilot-manifest";

export function uniqueSaleSession(input:PilotManifest,sales:readonly PdvLegalSale[]):boolean{
  if(!input.sessionWindowComplete||input.sessions.length>=200||sales.length>=500)return false;
  const current=input.sessions.filter(s=>s.id===input.sessionId);
  if(current.length!==1||current[0]!.startedAt!==input.startedAt||current[0]!.endedAt!==input.endedAt)return false;
  if(new Set(input.sessions.map(s=>s.id)).size!==input.sessions.length)return false;
  const visual={branchId:input.branchId,terminalId:input.terminalId,observedUnits:0,countConfidence:1,clockOffsetSeconds:input.clockOffsetSeconds};
  const target=compareCheckout({...visual,startedAt:input.startedAt,endedAt:input.endedAt},sales);
  if(target.status!=="matched"&&target.status!=="review")return false;
  if(input.sessions.some(s=>Date.parse(s.endedAt)<=Date.parse(s.startedAt)))return false;
  const sale=sales.find(s=>s.externalKey===target.saleKey)!;
  const opened=Date.parse(sale.openedAt!),closed=Date.parse(sale.receivedAt!);
  return input.sessions.filter(s=>opened<=Date.parse(s.endedAt)+input.clockOffsetSeconds*1000+60_000 &&
    closed>=Date.parse(s.startedAt)+input.clockOffsetSeconds*1000-60_000).length===1;
}

export async function processPilotSession(raw:unknown,modelPath:string){
  const input=pilotManifestSchema.parse(raw);
  const start=Date.parse(input.startedAt),end=Date.parse(input.endedAt);
  if(end<=start||end-start>30*60_000||Date.parse(input.deadline)<=Date.now())throw new Error("pdv_session_time_invalid");
  const {createHash}=await import("node:crypto");
  const {readFile,mkdtemp,writeFile,rm}=await import("node:fs/promises");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const frames:LocalVideoFrame[]=[];
  let bytes=0;
  for(const clip of input.clips){
    // Bind the approved file to the export; never silently substitute footage.
    const {stat}=await import("node:fs/promises");
    const size=(await stat(clip.filePath)).size;
    if(size>100*1024*1024)throw new Error("pdv_video_size_invalid");
    const content=await readFile(clip.filePath);
    if(createHash("sha256").update(content).digest("hex")!==clip.sha256)throw new Error("pdv_evidence_digest");
    const staging=await mkdtemp(join(tmpdir(),"pdv-verified-"));
    try {
    const verified=join(staging,"verified.mp4");
    await writeFile(verified,content,{mode:0o600});
    await withLocalVideoFrames({filePath:verified,clipStartedAt:clip.clipStartedAt,sampleEveryMs:250,consume:async clipFrames=>{
      for(const frame of clipFrames){
        const at=Date.parse(frame.timestamp);
        if(at<start||at>end)continue;
        bytes+=frame.jpeg.length;
        if(bytes>64*1024*1024||frames.length>=12000)throw new Error("pdv_session_frame_limit");
        frames.push(frame);
      }
    }});
    }finally{await rm(staging,{recursive:true,force:true});}
  }
  frames.sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp));
  // Overlapping clips can contain duplicate instants with different pixels. Do not arbitrarily choose one.
  const coverage=assessTemporalCoverage({startedAt:input.startedAt,endedAt:input.endedAt,frameTimes:frames.map(f=>f.timestamp),maxGapMs:500});
  const base={version:1,organizationId:input.organizationId,sessionId:input.sessionId,cameraId:input.cameraId,zoneId:input.zoneId,
    branchId:input.branchId,terminalId:input.terminalId,evidenceIds:input.clips.map(c=>c.assetId),coverage,
    validation:"experimental_not_homologated",skuIdentification:"none",status:"inconclusive" as const};
  if(coverage.status!=="covered")return {...base,reason:"video_"+coverage.reason,metrics:{frames:0,providerCalls:0,providerCostUsd:0,computeCostUsd:null}};
  if(input.clockUncertaintyMs>1000)return {...base,reason:"clock_uncertainty",metrics:{frames:0,providerCalls:0,providerCostUsd:0,computeCostUsd:null}};
  const result=await detectLocalObjects(frames,modelPath);
  const tracked=trackObjects(result.frames);
  const comparison=evaluateTrackedConference({sequence:{frames:tracked.frames,zone:input.zone,direction:input.direction,startedAt:input.startedAt,endedAt:input.endedAt},
    branchId:input.branchId,terminalId:input.terminalId,clockOffsetSeconds:input.clockOffsetSeconds,maxGapMs:500,
    sales:input.sales,uniqueSessionForSale:uniqueSaleSession(input,input.sales),unitsComparable:input.unitsComparable});
  const diagnostic=tracked.uncertainties.length?{status:"inconclusive" as const,reason:"tracking_uncertainty"}:comparison;
  // A generic COCO model has no validated recall for the checkout catalogue.
  // Even an apparently exact count MUST NOT become matched or review automatically.
  return {...base,reason:"model_not_homologated",uncertainties:tracked.uncertainties,diagnostic,metrics:result.metrics};
}

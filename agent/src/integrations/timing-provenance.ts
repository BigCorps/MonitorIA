/** Preparatory contract only. Capture/remux code does not yet emit this evidence.
 * An anchor must come from an authorized measured calibration, never file mtime,
 * upload time, requested clip start, or an assumption that source PTS means UTC.
 * This pure assessment checks consistency; it does not authenticate calibration. */
export type IntegrationTimingProvenanceV1=Readonly<{
 version:1;mediaSha256:string;runId:string;
 anchor:Readonly<{sourcePtsMs:number;measuredUtc:string;measurementUncertaintyMs:number;
  maxDriftPpm:number;calibrationId:string;validUntilUtc:string;origin:"measured_calibrated_clock"}>|null;
 mapping:readonly Readonly<{sourcePtsMs:number;outputPtsMs:number}>[];
 gaps:readonly Readonly<{sourceFromMs:number;sourceToMs:number}>[];
 discontinuities:readonly Readonly<{sourcePtsMs:number;reason:"restart"|"pts_jump"|"clock_jump"}>[];
}>;
export type TimingExpectation=Readonly<{mediaSha256:string;runId:string;outputStartPtsMs:number;outputEndPtsMs:number;maxUncertaintyMs:number;maxMappingGapMs:number}>;
export type TimingAssessment=
 | Readonly<{status:"inconclusive";reason:"invalid"|"scope"|"missing_anchor"|"missing_mapping"|"coverage"|"gap"|"discontinuity"|"drift"|"uncertainty"|"calibration_window"}>
 | Readonly<{status:"timed";startedAt:string;endedAt:string;uncertaintyMs:number;calibrationId:string;mediaSha256:string;runId:string}>;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,sha=/^[a-f0-9]{64}$/;
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const keys=(v:Record<string,unknown>,allowed:readonly string[])=>Object.keys(v).length===allowed.length&&Object.keys(v).every(k=>allowed.includes(k));
const number=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=1e12;
const instant=(v:unknown):number=>{
 if(typeof v!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(v))return NaN;
 const stamp=Date.parse(v);if(!Number.isFinite(stamp))return NaN;
 const suffix=v.endsWith("Z")?null:v.slice(-6),hours=suffix?Number(suffix.slice(1,3)):0,minutes=suffix?Number(suffix.slice(4,6)):0;
 if(hours>14||minutes>59||(hours===14&&minutes!==0))return NaN;
 const offset=(hours*60+minutes)*60000*(suffix?.startsWith("-")?-1:1);
 return new Date(stamp+offset).toISOString().slice(0,19)===v.slice(0,19)?stamp:NaN;
};
const fail=(reason:Extract<TimingAssessment,{status:"inconclusive"}>["reason"]):TimingAssessment=>({status:"inconclusive",reason});
export function assessIntegrationTiming(raw:unknown,expected:TimingExpectation):TimingAssessment {
 if(!object(expected)||!keys(expected,["mediaSha256","runId","outputStartPtsMs","outputEndPtsMs","maxUncertaintyMs","maxMappingGapMs"])||
    !sha.test(expected.mediaSha256)||!uuid.test(expected.runId)||!number(expected.outputStartPtsMs)||!number(expected.outputEndPtsMs)||expected.outputEndPtsMs<=expected.outputStartPtsMs||expected.outputEndPtsMs-expected.outputStartPtsMs>1800000||
    !number(expected.maxUncertaintyMs)||expected.maxUncertaintyMs<0||expected.maxUncertaintyMs>1000||!number(expected.maxMappingGapMs)||expected.maxMappingGapMs<=0||expected.maxMappingGapMs>1000)return fail("invalid");
 if(!object(raw)||!keys(raw,["version","mediaSha256","runId","anchor","mapping","gaps","discontinuities"])||raw.version!==1||typeof raw.mediaSha256!=="string"||!sha.test(raw.mediaSha256)||typeof raw.runId!=="string"||!uuid.test(raw.runId))return fail("invalid");
 if(raw.mediaSha256!==expected.mediaSha256||raw.runId!==expected.runId)return fail("scope");
 if(!Array.isArray(raw.mapping)||raw.mapping.length>12000||!Array.isArray(raw.gaps)||raw.gaps.length>12000||!Array.isArray(raw.discontinuities)||raw.discontinuities.length>12000)return fail("invalid");
 if(raw.anchor===null)return fail("missing_anchor");
 const a=raw.anchor;
 if(!object(a)||!keys(a,["sourcePtsMs","measuredUtc","measurementUncertaintyMs","maxDriftPpm","calibrationId","validUntilUtc","origin"])||
  !number(a.sourcePtsMs)||!number(a.measurementUncertaintyMs)||a.measurementUncertaintyMs<0||a.measurementUncertaintyMs>1000||!number(a.maxDriftPpm)||a.maxDriftPpm<0||a.maxDriftPpm>200||typeof a.calibrationId!=="string"||!uuid.test(a.calibrationId)||a.origin!=="measured_calibrated_clock")return fail("invalid");
 const utc=instant(a.measuredUtc),until=instant(a.validUntilUtc);
 if(!Number.isFinite(utc)||!Number.isFinite(until)||until<utc||until-utc>86400000)return fail("invalid");
 const mapping:{sourcePtsMs:number;outputPtsMs:number}[]=[];
 for(const p of raw.mapping){if(!object(p)||!keys(p,["sourcePtsMs","outputPtsMs"])||!number(p.sourcePtsMs)||!number(p.outputPtsMs))return fail("invalid");mapping.push({sourcePtsMs:p.sourcePtsMs,outputPtsMs:p.outputPtsMs});}
 if(mapping.length<2)return fail("missing_mapping");
 for(let i=1;i<mapping.length;i++){
  const before=mapping[i-1]!,after=mapping[i]!,ds=after.sourcePtsMs-before.sourcePtsMs,dt=after.outputPtsMs-before.outputPtsMs;
  if(ds<=0||dt<=0)return fail("invalid");
  // Mapping permits only normal-rate media with at most 2ms rounding error.
  if(Math.abs(ds-dt)>2+dt*a.maxDriftPpm/1e6)return fail("drift");
 }
 const first=mapping[0]!,last=mapping[mapping.length-1]!;
 if(first.outputPtsMs>expected.outputStartPtsMs||last.outputPtsMs<expected.outputEndPtsMs)return fail("coverage");
 function sourceAt(output:number):number {
  for(let i=1;i<mapping.length;i++){const l=mapping[i-1]!,r=mapping[i]!;if(output>=l.outputPtsMs&&output<=r.outputPtsMs)return l.sourcePtsMs+(output-l.outputPtsMs)*(r.sourcePtsMs-l.sourcePtsMs)/(r.outputPtsMs-l.outputPtsMs);}
  return NaN;
 }
 const sourceStart=sourceAt(expected.outputStartPtsMs),sourceEnd=sourceAt(expected.outputEndPtsMs);
 for(let i=1;i<mapping.length;i++){const l=mapping[i-1]!,r=mapping[i]!;if(r.outputPtsMs>expected.outputStartPtsMs&&l.outputPtsMs<expected.outputEndPtsMs&&r.outputPtsMs-l.outputPtsMs>expected.maxMappingGapMs)return fail("gap");}
 for(const g of raw.gaps){if(!object(g)||!keys(g,["sourceFromMs","sourceToMs"])||!number(g.sourceFromMs)||!number(g.sourceToMs)||g.sourceToMs<=g.sourceFromMs)return fail("invalid");if(g.sourceToMs>sourceStart&&g.sourceFromMs<sourceEnd)return fail("gap");}
 for(const d of raw.discontinuities){if(!object(d)||!keys(d,["sourcePtsMs","reason"])||!number(d.sourcePtsMs)||!["restart","pts_jump","clock_jump"].includes(String(d.reason)))return fail("invalid");if(d.sourcePtsMs>=sourceStart&&d.sourcePtsMs<=sourceEnd)return fail("discontinuity");}
 const start=utc+sourceStart-a.sourcePtsMs,end=utc+sourceEnd-a.sourcePtsMs;
 if(start<utc||end>until)return fail("calibration_window");
 // 2ms covers bounded mapping rounding; drift grows with distance to measured anchor.
 const uncertainty=a.measurementUncertaintyMs+2+Math.max(Math.abs(sourceStart-a.sourcePtsMs),Math.abs(sourceEnd-a.sourcePtsMs))*a.maxDriftPpm/1e6;
 if(Math.ceil(uncertainty)>expected.maxUncertaintyMs)return fail("uncertainty");
 return {status:"timed",startedAt:new Date(start).toISOString(),endedAt:new Date(end).toISOString(),uncertaintyMs:Math.ceil(uncertainty),calibrationId:a.calibrationId,mediaSha256:raw.mediaSha256,runId:raw.runId};
}

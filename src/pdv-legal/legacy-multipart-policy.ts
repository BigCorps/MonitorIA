import {matchesPaidFiscalCount,finalizeV4Sale,type V4Fiscal} from "./local-pdv-v4-policy";
import {multipartManifest,multipartSamplesCover,type MultipartClip} from "./multipart-v4-policy";
import {selectContinuousCounterReviewIndices,selectLegacyContextIndices} from "./counter-review-selection";

export type LegacyPart=MultipartClip&{analysis_zone_id:string|null};
export function legacyMultipartManifest(rows:readonly LegacyPart[],moduleId:string,now=Date.now()){
 if(!moduleId||!rows.length||rows.some(r=>r.local_module_id!==moduleId||!r.analysis_zone_id||r.analysis_zone_id!==rows[0]!.analysis_zone_id))return null;
 return multipartManifest(rows.map(r=>({...r,local_module_id:null,visual_submitted:false})),now);
}
export type JointFrame={partIndex:number;offsetMs:number;evidenceId:string;sha256:string;score:number};
export function selectJointFrames<T extends JointFrame>(frames:readonly T[],parts:Parameters<typeof multipartSamplesCover>[0],limit:number,contextual=false):T[]{
 if(limit<parts.length||limit>64||!multipartSamplesCover(parts,frames,512))throw Error("joint_frame_coverage");
 const groups=parts.map(p=>frames.filter(f=>f.partIndex===p.partIndex));
 const budgets=groups.map(()=>1);
 for(let remaining=limit-parts.length;remaining>0;remaining--){
  const i=groups.map((g,i)=>({i,weight:Math.min(32,g.length)>budgets[i]!?parts[i]!.durationMs/(budgets[i]!+1):-1})).sort((a,b)=>b.weight-a.weight)[0];
  if(!i||i.weight<0)break;
  budgets[i.i]=budgets[i.i]!+1;
 }
 const selected=groups.flatMap((g,i)=>budgets[i]===1?[g.reduce((best,f)=>f.score>best.score?f:best)]:(contextual?selectLegacyContextIndices(g,budgets[i]!):selectContinuousCounterReviewIndices(g,budgets[i]!)).map(j=>g[j]!));
 if(!multipartSamplesCover(parts,selected,limit))throw Error("joint_frame_coverage");
 return selected;
}
type Pass={count:number|null;observed?:number|null;observation?:unknown;usage:unknown};
export async function runJointReview(fiscal:V4Fiscal,passes:{first:()=>Promise<Pass>;second:()=>Promise<Pass>;third:()=>Promise<Pass>;authorize:()=>Promise<boolean>}){
 const reports:Pass[]=[];
 for(const call of [passes.first,passes.second,passes.third]){
  if(!await passes.authorize())throw Error("joint_source_changed");
  const report=await call();reports.push(report);
  if(!await passes.authorize())throw Error("joint_source_changed");
  if(matchesPaidFiscalCount(fiscal,report.count)||matchesPaidFiscalCount(fiscal,report.observed)){
   const found=matchesPaidFiscalCount(fiscal,report.count)?report.count:report.observed??null;
   return {stage:reports.length,reports,final:finalizeV4Sale({fiscal,independentCount:found,contextualRequired:false,contextualCount:null,receiptUnchanged:true,completeVideo:true})};
  }
 }
 const last=reports[2]!;
 return {stage:3,reports,final:finalizeV4Sale({fiscal,independentCount:null,contextualRequired:true,contextualCount:last.count,observedCount:last.observed??reports[0]?.count??reports[1]?.count??null,receiptUnchanged:true,completeVideo:true})};
}

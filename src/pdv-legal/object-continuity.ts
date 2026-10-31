import {createHash} from 'node:crypto';

/**
 * Deterministic cross-zone OBJECT continuity on ONE decoder timeline.
 *
 * Input is detector-agnostic evidence: immutable frames (id, PTS, SHA-256) and per-frame object
 * observations carrying a detector-local track id. Identity across zones is accepted ONLY when the
 * same track is followed frame by frame from service zone A to service zone B with:
 *  - no lost/undecoded frame and no PTS gap above `maxFrameGapMs` anywhere in the span;
 *  - physically plausible motion between consecutive observations (no identity switch);
 *  - occlusions (including passage under ignore masks) shorter than `maxOcclusionMs` and with no
 *    other object able to take its place during the occlusion;
 *  - no similar object within the gating radius at any observed frame (two similar bottles);
 *  - visibility ratio above `minVisibleRatio`;
 *  - hysteresis: at least `minDwellObservations` consecutive observations inside the origin AND the
 *    destination zone, so a blob flickering over a shared/adjacent ROI border is never a transfer
 *    (no double count from crossing the boundary back and forth);
 *  - a homologated detector/tracker reference. Without it the result stays a CANDIDATE.
 * Appearance, colour, proximity alone, time alone, people or terminal activity are never used.
 * A container (bag) or merged blob can be followed but its unit count is unknown.
 * The output never contains a fiscal sale key: it is evidence, not a reconciliation verdict.
 */
export type Point=Readonly<{x:number;y:number}>;
export type ObjectFrame=Readonly<{frameId:string;ptsMs:number;sha256:string;decoded:boolean}>;
export type ObjectObservation=Readonly<{frameId:string;trackId:string;x:number;y:number;kind:'item'|'container'|'unknown';merged?:boolean}>;
export type ContinuityZone=Readonly<{zoneId:string;type:'service'|'ignore';polygon:readonly Point[]}>;
export type ObjectContinuityInput=Readonly<{
 version:1;timelineId:string;roiVersion:string;frames:readonly ObjectFrame[];observations:readonly ObjectObservation[];
 zones:readonly ContinuityZone[];detector:Readonly<{name:string;homologationReference:string|null}>;
}>;
export type ContinuityParams=Readonly<{maxFrameGapMs:number;maxOcclusionMs:number;maxSpeedPerSecond:number;gatingRadius:number;minVisibleRatio:number;minDwellObservations:number}>;
export const defaultContinuityParams:ContinuityParams={maxFrameGapMs:250,maxOcclusionMs:1000,maxSpeedPerSecond:0.8,gatingRadius:0.06,minVisibleRatio:0.8,minDwellObservations:3};
export type ContinuityReason='invalid_timeline'|'frame_loss'|'implausible_motion'|'occlusion_too_long'|'ambiguous_occlusion'|'similar_object_nearby'|'low_visibility'|'grouped_or_bagged'|'detector_not_homologated';
export type ContinuityTransfer=Readonly<{
 trackId:string;fromZoneId:string;toZoneId:string;firstPtsMs:number;lastPtsMs:number;visibleRatio:number;
 established:boolean;reasons:readonly ContinuityReason[];frames:readonly Readonly<{frameId:string;ptsMs:number;sha256:string}>[];
}>;
export type ObjectContinuityResult=Readonly<{
 version:1;status:'established'|'inconclusive'|'no_transfer';reasons:readonly ContinuityReason[];
 identityEstablished:boolean;unitsComparable:boolean;establishedUnits:number|null;transfers:readonly ContinuityTransfer[];
 audit:Readonly<{timelineId:string;roiVersion:string;inputDigest:string;frameCount:number;gaps:readonly Readonly<{fromPtsMs:number;toPtsMs:number}>[];detector:string;homologationReference:string|null}>;
}>;

const HEX=/^[a-f0-9]{64}$/;
const finite01=(n:number)=>Number.isFinite(n)&&n>=0&&n<=1;
function inside(p:Point,poly:readonly Point[]){let hit=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const a=poly[i]!,b=poly[j]!;if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)hit=!hit;}return hit;}
const dist=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
function canonical(v:unknown):string{if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical((v as Record<string,unknown>)[k])).join(',')+'}';return JSON.stringify(v);}

export function assessObjectContinuity(input:ObjectContinuityInput,params:ContinuityParams=defaultContinuityParams):ObjectContinuityResult{
 const inputDigest=createHash('sha256').update(canonical(input)).digest('hex');
 const audit=(gaps:{fromPtsMs:number;toPtsMs:number}[]=[])=>({timelineId:input.timelineId,roiVersion:input.roiVersion,inputDigest,frameCount:input.frames.length,gaps,detector:input.detector.name,homologationReference:input.detector.homologationReference});
 const invalid=():ObjectContinuityResult=>({version:1,status:'inconclusive',reasons:['invalid_timeline'],identityEstablished:false,unitsComparable:false,establishedUnits:null,transfers:[],audit:audit()});
 // Immutable, strictly monotonic timeline; every observation must cite a decoded frame of it.
 const frames=input.frames,index=new Map<string,number>();
 if(input.version!==1||!frames.length||frames.length>100000)return invalid();
 for(let i=0;i<frames.length;i++){const f=frames[i]!;if(index.has(f.frameId)||!HEX.test(f.sha256)||!Number.isFinite(f.ptsMs)||(i>0&&f.ptsMs<=frames[i-1]!.ptsMs))return invalid();index.set(f.frameId,i);}
 const services=input.zones.filter(z=>z.type==='service'),ignores=input.zones.filter(z=>z.type==='ignore');
 if(services.length<2||input.zones.some(z=>z.polygon.length<3||z.polygon.some(p=>!finite01(p.x)||!finite01(p.y))))return invalid();
 for(const o of input.observations){const i=index.get(o.frameId);if(i===undefined||!frames[i]!.decoded||!finite01(o.x)||!finite01(o.y)||!o.trackId)return invalid();}
 // Timeline gaps: undecoded frames or PTS jumps. A gap breaks every chain that spans it.
 const gaps:{fromPtsMs:number;toPtsMs:number}[]=[];
 for(let i=0;i<frames.length;i++){const f=frames[i]!;if(!f.decoded)gaps.push({fromPtsMs:frames[Math.max(0,i-1)]!.ptsMs,toPtsMs:frames[Math.min(frames.length-1,i+1)]!.ptsMs});else if(i>0&&f.ptsMs-frames[i-1]!.ptsMs>params.maxFrameGapMs)gaps.push({fromPtsMs:frames[i-1]!.ptsMs,toPtsMs:f.ptsMs});}
 // Observations under an ignore mask are not evidence (masked, i.e. occluded for continuity).
 const usable=input.observations.filter(o=>!ignores.some(z=>inside(o,z.polygon)));
 const byFrame=new Map<number,ObjectObservation[]>();for(const o of usable){const i=index.get(o.frameId)!;(byFrame.get(i)??byFrame.set(i,[]).get(i)!).push(o);}
 const tracks=new Map<string,{i:number;o:ObjectObservation}[]>();
 for(const o of usable){const list=tracks.get(o.trackId)??[];list.push({i:index.get(o.frameId)!,o});tracks.set(o.trackId,list);}
 const transfers:ContinuityTransfer[]=[];
 for(const [trackId,raw] of [...tracks.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0)){
  const path=raw.sort((a,b)=>a.i-b.i);
  if(path.some((p,k)=>k>0&&p.i===path[k-1]!.i))return invalid(); // one track id twice in one frame
  const zoneOf=(o:Point)=>services.find(z=>inside(o,z.polygon))?.zoneId??null;
  // Runs of consecutive in-zone observations; runs shorter than the dwell are border flicker/noise.
  const runs:{zone:string;first:number;last:number;count:number}[]=[];
  for(let k=0;k<path.length;k++){const z=zoneOf(path[k]!.o);if(!z)continue;const r=runs[runs.length-1];if(r&&r.zone===z){r.last=k;r.count++;}else runs.push({zone:z,first:k,last:k,count:1});}
  const stable:typeof runs=[];
  for(const r of runs){if(r.count<params.minDwellObservations)continue;const prev=stable[stable.length-1];if(prev&&prev.zone===r.zone){prev.last=r.last;prev.count+=r.count;}else stable.push({...r});}
  // Each change between stable zone stays is one candidate transfer A -> B.
  for(let n=1;n<stable.length;n++){
   const a=stable[n-1]!,b=stable[n]!;
   {
    const seg=path.slice(a.last,b.first+1),from=seg[0]!.i,to=seg[seg.length-1]!.i,reasons=new Set<ContinuityReason>();
    const stay=path.slice(a.first,b.first+1),stayFrom=stay[0]!.i;
    const t0=frames[from]!.ptsMs,t1=frames[to]!.ptsMs;
    if(gaps.some(g=>g.toPtsMs>t0&&g.fromPtsMs<t1))reasons.add('frame_loss');
    for(let s=1;s<seg.length;s++){
     const p=seg[s-1]!,q=seg[s]!,dt=(frames[q.i]!.ptsMs-frames[p.i]!.ptsMs)/1000;
     if(dist(p.o,q.o)>params.maxSpeedPerSecond*dt+1e-9)reasons.add('implausible_motion');
     if(q.i-p.i>1){ // occluded (not observed, or masked) on the frames in between
      if((frames[q.i]!.ptsMs-frames[p.i]!.ptsMs)>params.maxOcclusionMs)reasons.add('occlusion_too_long');
      const reach=params.gatingRadius+params.maxSpeedPerSecond*dt;
      for(let f=p.i;f<=q.i;f++)if((byFrame.get(f)??[]).some(o=>o.trackId!==trackId&&(dist(o,p.o)<=reach||dist(o,q.o)<=reach)))reasons.add('ambiguous_occlusion');
     }
    }
    for(const p of seg)if((byFrame.get(p.i)??[]).some(o=>o.trackId!==trackId&&dist(o,p.o)<=params.gatingRadius))reasons.add('similar_object_nearby');
    const visibleRatio=stay.length/(to-stayFrom+1);
    if(visibleRatio<params.minVisibleRatio)reasons.add('low_visibility');
    if(stay.some(p=>p.o.kind!=='item'||p.o.merged))reasons.add('grouped_or_bagged');
    if(!input.detector.homologationReference)reasons.add('detector_not_homologated');
    const identityBlocking=[...reasons].filter(r=>r!=='grouped_or_bagged');
    transfers.push({trackId,fromZoneId:a.zone,toZoneId:b.zone,firstPtsMs:t0,lastPtsMs:t1,visibleRatio:Math.round(visibleRatio*1000)/1000,
     established:identityBlocking.length===0,reasons:[...reasons].sort(),frames:seg.map(p=>({frameId:frames[p.i]!.frameId,ptsMs:frames[p.i]!.ptsMs,sha256:frames[p.i]!.sha256}))});
   }
  }
 }
 const reasons=[...new Set(transfers.flatMap(t=>t.reasons))].sort();
 if(!transfers.length)return {version:1,status:'no_transfer',reasons:[],identityEstablished:false,unitsComparable:false,establishedUnits:null,transfers,audit:audit(gaps)};
 const identity=transfers.every(t=>t.established);
 const units=identity&&transfers.every(t=>!t.reasons.includes('grouped_or_bagged'));
 return {version:1,status:identity?'established':'inconclusive',reasons,identityEstablished:identity,unitsComparable:units,establishedUnits:units?transfers.length:null,transfers,audit:audit(gaps)};
}

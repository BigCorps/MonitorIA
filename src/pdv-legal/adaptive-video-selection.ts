/** Select immutable decoded frame indices. Motion is only a sampling signal,
 * never a product detector. Keep temporal anchors and pairs around bursts. */
export type AdaptiveCandidate=Readonly<{offsetMs:number;pixels:Uint8Array}>;
export function selectAdaptiveVideoIndices(frames:readonly AdaptiveCandidate[],limit:number,priorityOffsetsMs:readonly number[]=[],pairedMotion=false):number[]{
 if(!Number.isSafeInteger(limit)||limit<4||limit>64||frames.length<2||frames.length>801)throw Error("pdv_adaptive_bounds");
 const size=frames[0]!.pixels.length;
 if(!size||size>4096||frames.some((f,i)=>f.pixels.length!==size||!Number.isFinite(f.offsetMs)||f.offsetMs<0||(i>0&&f.offsetMs<=frames[i-1]!.offsetMs)))throw Error("pdv_adaptive_frames");
 if(frames.length<=limit)return frames.map((_,i)=>i);
 const selected=new Set<number>([0,frames.length-1]);
 // Reserve at least 85% of the budget for evenly spaced anchors. The worst
 // gap is bounded by anchor spacing plus two source-cadence intervals; motion
 // can only insert frames, never remove anchors or enlarge the gap.
 const start=frames[0]!.offsetMs,end=frames.at(-1)!.offsetMs;
 // Shorter clips do not need 55 uniformly spaced frames to keep a 3.5s gap.
 // Preserve the original anchor floor for legacy reservations. New frozen
 // plans reserve enough anchors for <=3s target spacing, plus half the budget.
 const anchors=pairedMotion?Math.min(limit,Math.max(2,Math.ceil(limit*.5),Math.ceil((end-start)/3000)+1)):Math.max(2,Math.ceil(limit*.85));
 for(let i=1;i<anchors-1;i++){
  const target=start+(end-start)*i/(anchors-1);
  let best=0;
  for(let j=1;j<frames.length;j++)if(Math.abs(frames[j]!.offsetMs-target)<Math.abs(frames[best]!.offsetMs-target))best=j;
  selected.add(best);
 }
 // Optional frozen calibrated timing hints only allocate spare positions.
 // The full-window anchor floor is unchanged; timestamps never count products.
 if(priorityOffsetsMs.length>100||priorityOffsetsMs.some(t=>!Number.isSafeInteger(t)||t<0||t>end+1000))throw Error("pdv_adaptive_hints_invalid");
 const spare=limit-selected.size;
 const hints=[...new Set(priorityOffsetsMs)].sort((a,b)=>a-b);
 // A full-length clip can have only three spare slots: keep one actual
 // fiscal pair when calibrated instead of rounding its allocation to zero.
 const hintSlots=pairedMotion&&hints.length&&spare>=2?Math.min(spare,Math.max(2,Math.floor(spare/2))):Math.floor(spare/2);
 const hintCount=Math.min(pairedMotion?Math.floor(hintSlots/2):hintSlots,hints.length);
 const nearest=(target:number)=>{let best=-1,distance=Infinity;
  for(let j=0;j<frames.length;j++)if(Math.abs(frames[j]!.offsetMs-target)<distance){distance=Math.abs(frames[j]!.offsetMs-target);best=j;}
  return distance<=750?best:-1;
 };
 for(let i=0;i<hintCount;i++){
  const target=hints[Math.round((i+.5)*hints.length/hintCount-.5)]!;
  if(pairedMotion){
   // Sample both sides of the fiscal instant, not a presumed item crossing.
   for(const t of [target-500,target+500]){const j=nearest(t);if(j>=0&&selected.size<limit)selected.add(j);}
  }else{
   let best=-1,distance=Infinity;
   for(let j=0;j<frames.length;j++)if(!selected.has(j)&&Math.abs(frames[j]!.offsetMs-target)<distance){distance=Math.abs(frames[j]!.offsetMs-target);best=j;}
   if(best>=0&&distance<=750)selected.add(best);
  }
 }
 // Ignore global light changes and emphasize localized intensity change.
 // Neighbors bracket an appearance, rather than sampling only its peak.
 const changes=frames.slice(1).map((f,i)=>{
  const a=frames[i]!.pixels,b=f.pixels;
  let mean=0;for(let p=0;p<size;p++)mean+=b[p]!-a[p]!;
  mean/=size;
  let score=0;for(let p=0;p<size;p++){const d=Math.abs(b[p]!-a[p]!-mean);score+=Math.max(0,d-8);}
  return {i:i+1,score:score/size};
 }).sort((a,b)=>b.score-a.score||a.i-b.i);
 const bursts:number[]=[];
 for(const {i,score} of changes){
  if(selected.size>=limit||score<.35)break;
  if(bursts.some(j=>Math.abs(frames[i]!.offsetMs-frames[j]!.offsetMs)<750))continue;
  const pair=pairedMotion?[i,nearest(frames[i]!.offsetMs+500),nearest(frames[i]!.offsetMs-500)]:[i,Math.min(i+1,frames.length-1),i-1];
  for(const j of pair){if(selected.size>=limit)break;if(j>=0)selected.add(j);}
  bursts.push(i);
 }
 // With no motion or spare slots, fill the largest uncovered time intervals.
 while(selected.size<limit){
  const ordered=[...selected].sort((a,b)=>a-b);
  let best=-1,score=-1;
  for(let k=1;k<ordered.length;k++){
   const a=ordered[k-1]!,b=ordered[k]!;
   if(b-a<2)continue;
   const mid=(frames[a]!.offsetMs+frames[b]!.offsetMs)/2;
   let j=a+1;for(let n=a+2;n<b;n++)if(Math.abs(frames[n]!.offsetMs-mid)<Math.abs(frames[j]!.offsetMs-mid))j=n;
   const gap=frames[b]!.offsetMs-frames[a]!.offsetMs;
   if(gap>score){score=gap;best=j;}
  }
  if(best<0)break;selected.add(best);
 }
 return [...selected].sort((a,b)=>a-b);
}

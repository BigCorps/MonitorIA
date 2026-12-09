/** Independent simultaneous count. No receipt, tracking IDs or sum across time. */
export const COUNTER_REVIEW_MAX_FRAMES=12;
export type CounterReviewSample=Readonly<{evidenceId:string;offsetMs:number;sha256:string;score:number}>;
export function selectCounterReviewIndices(frames:readonly CounterReviewSample[],maxFrames=COUNTER_REVIEW_MAX_FRAMES):number[]{
 if(!Number.isInteger(maxFrames)||maxFrames<2||maxFrames>32)throw new Error("counter_review_frame_limit");
 if(frames.length<2||frames.length>64||new Set(frames.map(f=>f.evidenceId)).size!==frames.length||frames.some((f,i)=>!Number.isFinite(f.score)||!Number.isSafeInteger(f.offsetMs)||i>0&&f.offsetMs<=frames[i-1]!.offsetMs))throw new Error("counter_review_frames_invalid");
 const n=Math.min(maxFrames,frames.length);
 if(n===frames.length)return frames.map((_,i)=>i);
 const chosen=new Set<number>();
 const uniform=Math.min(maxFrames===COUNTER_REVIEW_MAX_FRAMES?6:Math.ceil(n/2),n);
 for(let i=0;i<uniform;i++)chosen.add(Math.round(i*(frames.length-1)/(uniform-1)));
 const ranked=frames.map((f,i)=>({i,score:f.score})).sort((a,b)=>b.score-a.score||a.i-b.i);
 for(const {i} of ranked){if(chosen.size>=n)break;if([...chosen].every(j=>Math.abs(frames[i]!.offsetMs-frames[j]!.offsetMs)>=2000))chosen.add(i);}
 for(const {i} of ranked){if(chosen.size>=n)break;chosen.add(i);}
 return [...chosen].sort((a,b)=>a-b);
}
export type CounterReviewSnapshot=Readonly<{evidenceId:string;offsetMs:number;visibleItems:number;confidence:number;groups:readonly {kind:string;count:number}[]}>;
export type CounterWireSnapshot=Readonly<{frameNumber:number;visibleItems:number;confidence:number;groups:readonly {kind:string;count:number}[]}>;
export function corroborateCounterReview(raw:readonly CounterWireSnapshot[],frames:readonly CounterReviewSample[]):{count:number|null;snapshots:CounterReviewSnapshot[]}{
 const seen=new Set<number>(),accepted:CounterReviewSnapshot[]=[],byCount=new Map<number,Set<string>>();
 for(const s of raw){
  if(!Number.isSafeInteger(s.frameNumber)||s.frameNumber<1||s.frameNumber>frames.length||seen.has(s.frameNumber))return {count:null,snapshots:[]};
  seen.add(s.frameNumber);
  const f=frames[s.frameNumber-1]!;
  if(!Number.isFinite(s.confidence)||s.confidence<.8||s.confidence>1||!Number.isSafeInteger(s.visibleItems)||s.visibleItems<1||s.visibleItems>100||!s.groups.length||
   s.groups.some(g=>!["packaged_item","bottle_or_can","produce"].includes(g.kind)||!Number.isSafeInteger(g.count)||g.count<1||g.count>100)||s.groups.reduce((n,g)=>n+g.count,0)!==s.visibleItems)continue;
  accepted.push({evidenceId:f.evidenceId,offsetMs:f.offsetMs,visibleItems:s.visibleItems,confidence:s.confidence,groups:s.groups});
  const hashes=byCount.get(s.visibleItems)??new Set<string>();hashes.add(f.sha256);byCount.set(s.visibleItems,hashes);
 }
 const supported=[...byCount].filter(([n,hashes])=>hashes.size>=2&&accepted.some(a=>a.visibleItems===n&&accepted.some(b=>b.visibleItems===n&&Math.abs(a.offsetMs-b.offsetMs)>=500))).map(([n])=>n);
 return {count:supported.length?Math.max(...supported):null,snapshots:accepted};
}

/** Independent simultaneous count. No receipt, tracking IDs or sum across time. */
export const COUNTER_REVIEW_MAX_FRAMES=12;
export type CounterReviewSample=Readonly<{evidenceId:string;offsetMs:number;sha256:string;score:number}>;
export function selectCounterReviewIndices(frames:readonly CounterReviewSample[],maxFrames=COUNTER_REVIEW_MAX_FRAMES):number[]{
 if(!Number.isInteger(maxFrames)||maxFrames<2||maxFrames>32)throw new Error("counter_review_frame_limit");
 if(frames.length<2||frames.length>64||new Set(frames.map(f=>f.evidenceId)).size!==frames.length||frames.some((f,i)=>!Number.isFinite(f.score)||!Number.isSafeInteger(f.offsetMs)||i>0&&f.offsetMs<=frames[i-1]!.offsetMs))throw new Error("counter_review_frames_invalid");
 const n=Math.min(maxFrames,frames.length);
 if(n===frames.length)return frames.map((_,i)=>i);
 const chosen=new Set<number>();
 const uniform=Math.max(2,Math.min(maxFrames===COUNTER_REVIEW_MAX_FRAMES?6:Math.ceil(n/2),n));
 for(let i=0;i<uniform;i++)chosen.add(Math.round(i*(frames.length-1)/(uniform-1)));
 const ranked=frames.map((f,i)=>({i,score:f.score})).sort((a,b)=>b.score-a.score||a.i-b.i);
 for(const {i} of ranked){if(chosen.size>=n)break;if([...chosen].every(j=>Math.abs(frames[i]!.offsetMs-frames[j]!.offsetMs)>=2000))chosen.add(i);}
 for(const {i} of ranked){if(chosen.size>=n)break;chosen.add(i);}
 return [...chosen].sort((a,b)=>a-b);
}
/** Attended checkouts need neighboring, distinct frames as well as broad
 * temporal coverage. Pair selection does not use a receipt or infer a count.
 * Keep the old selector for autonomous checkout and preserve the 32-frame cap. */
export function selectContinuousCounterReviewIndices(frames:readonly CounterReviewSample[],maxFrames=32):number[]{
 const fallback=selectCounterReviewIndices(frames,maxFrames);
 if(frames.length<=maxFrames)return fallback;
 const n=Math.min(frames.length,maxFrames),chosen=new Set<number>();
 const anchors=Math.max(2,Math.ceil(n/2));
 for(let i=0;i<anchors;i++)chosen.add(Math.round(i*(frames.length-1)/(anchors-1)));
 const pairs:{a:number;b:number;score:number}[]=[];
 for(let a=0;a<frames.length;a++)for(let b=a+1;b<frames.length;b++){
  const gap=frames[b]!.offsetMs-frames[a]!.offsetMs;
  if(gap>2500)break;
  if(gap<500||frames[a]!.sha256===frames[b]!.sha256)continue;
  pairs.push({a,b,score:Math.min(frames[a]!.score,frames[b]!.score)+.25*Math.max(frames[a]!.score,frames[b]!.score)});
 }
 pairs.sort((a,b)=>b.score-a.score||a.a-b.a||a.b-b.b);
 const peaks:number[]=[];
 for(const pair of pairs){
  const need=Number(!chosen.has(pair.a))+Number(!chosen.has(pair.b));
  if(!need||chosen.size+need>n||peaks.some(i=>Math.abs(frames[i]!.offsetMs-frames[pair.a]!.offsetMs)<2000))continue;
  chosen.add(pair.a);chosen.add(pair.b);peaks.push(pair.a);
  if(chosen.size>=n)break;
 }
 for(const i of fallback){if(chosen.size>=n)break;chosen.add(i);}
 return [...chosen].sort((a,b)=>a-b);
}

export type CounterReviewSnapshot=Readonly<{evidenceId:string;offsetMs:number;visibleItems:number;confidence:number;groups:readonly {kind:string;count:number}[]}>;
export type CounterWireSnapshot=Readonly<{frameNumber:number;visibleItems:number;confidence:number;groups:readonly {kind:string;count:number}[]}>;
export function corroborateCounterReview(raw:readonly CounterWireSnapshot[],frames:readonly CounterReviewSample[],continuous=false):{count:number|null;snapshots:CounterReviewSnapshot[]}{
 const seen=new Set<number>(),accepted:CounterReviewSnapshot[]=[],byCount=new Map<number,Set<string>>();
 for(const s of raw){
  if(!Number.isSafeInteger(s.frameNumber)||s.frameNumber<1||s.frameNumber>frames.length||seen.has(s.frameNumber))return {count:null,snapshots:[]};
  seen.add(s.frameNumber);
  const f=frames[s.frameNumber-1]!;
  if(!Number.isFinite(s.confidence)||s.confidence<.8||s.confidence>1||!Number.isSafeInteger(s.visibleItems)||s.visibleItems<1||s.visibleItems>100||!s.groups.length||
   s.groups.some(g=>!(["packaged_item","bottle_or_can","produce"].includes(g.kind)||(continuous&&g.kind==="other_merchandise"))||!Number.isSafeInteger(g.count)||g.count<1||g.count>100)||s.groups.reduce((n,g)=>n+g.count,0)!==s.visibleItems)continue;
  accepted.push({evidenceId:f.evidenceId,offsetMs:f.offsetMs,visibleItems:s.visibleItems,confidence:s.confidence,groups:s.groups});
  const hashes=byCount.get(s.visibleItems)??new Set<string>();hashes.add(f.sha256);byCount.set(s.visibleItems,hashes);
 }
 const hashById=new Map(frames.map(f=>[f.evidenceId,f.sha256]));
 const supported=[...byCount].filter(([n,hashes])=>hashes.size>=2&&accepted.some(a=>a.visibleItems===n&&accepted.some(b=>b.visibleItems===n&&hashById.get(a.evidenceId)!==hashById.get(b.evidenceId)&&Math.abs(a.offsetMs-b.offsetMs)>=500))).map(([n])=>n);
 return {count:supported.length?Math.max(...supported):null,snapshots:accepted};
}

/** Legacy contextual sampling: reserve at least two thirds of the budget for
 * broad time coverage. With no activity signal, avoid early-frame tie bias. */
export function selectLegacyContextIndices(frames:readonly CounterReviewSample[],maxFrames=24):number[]{
 const fallback=selectCounterReviewIndices(frames,maxFrames);
 if(frames.length<=maxFrames)return fallback;
 const n=Math.min(frames.length,maxFrames),chosen=new Set<number>();
 const anchors=Math.ceil(n*2/3),start=frames[0]!.offsetMs,end=frames.at(-1)!.offsetMs;
 for(let i=0;i<anchors;i++){
  const target=start+(end-start)*i/(anchors-1);
  let nearest=0;for(let j=1;j<frames.length;j++)if(Math.abs(frames[j]!.offsetMs-target)<Math.abs(frames[nearest]!.offsetMs-target))nearest=j;
  chosen.add(nearest);
 }
 const candidates=frames.map((f,i)=>({i,score:f.score}));
 while(chosen.size<n){
  const ranked=candidates.filter(x=>!chosen.has(x.i)).map(x=>({...x,gap:Math.min(...[...chosen].map(j=>Math.abs(frames[x.i]!.offsetMs-frames[j]!.offsetMs)))})).sort((a,b)=>(b.score>0?1:0)-(a.score>0?1:0)||b.score-a.score||b.gap-a.gap||a.i-b.i);
  if(!ranked.length)break;chosen.add(ranked[0]!.i);
 }
 return [...chosen].sort((a,b)=>a-b);
}

/** Only schema-validated provider output. No image, identity or free text is persisted.
 * Counts overlap: a low-confidence group can also have a mismatched sum. */
export function describeUncorroborated(raw:readonly CounterWireSnapshot[], accepted:number){
 const duplicateFrame=new Set(raw.map(s=>s.frameNumber)).size!==raw.length;
 const lowConfidence=raw.filter(s=>s.confidence<0.8).length;
 const inconsistentSum=raw.filter(s=>s.groups.reduce((n,g)=>n+g.count,0)!==s.visibleItems).length;
 return {returned:raw.length,accepted,duplicateFrame,lowConfidence,inconsistentSum};
}

const safeCounterFailures=new Set([
 "counter_source_unavailable","counter_scope_mismatch","counter_syndata_scope_mismatch",
 "counter_onii_scope_mismatch","counter_denied","counter_zone_unavailable","counter_zone_changed",
 "counter_manifest_invalid","counter_storage_unavailable","counter_storage_scope","counter_download_failed",
 "counter_frame_size","counter_frame_digest","counter_crop_size","counter_crop_invalid","counter_review_frames_invalid"
]);
export function counterFailureReason(error:unknown,stage:string){
 if(error instanceof Error && safeCounterFailures.has(error.message))return error.message;
 const phase=["source","zone","frames","selection","decision","provider","result"].includes(stage)?stage:"unknown";
 const timeout=error instanceof Error && (error.name==="TimeoutError"||error.name==="AbortError");
 return "counter_review_failed_"+phase+(timeout?"_aborted":"");
}

import { matchesVisitFeed, visitDayCoverage, type VisitDay, type VisitInputs, type FeedReference } from "./visit-day";

type Point = Readonly<{x:number; y:number}>;
type Door = Readonly<{zone_type:"entry"|"exit"; polygon:readonly Point[]}>;
type Person = Readonly<{
  class:string; confidence:number; box:readonly number[];
}>;
type Frame = Readonly<{
  atMs:number; width:number; height:number; continuityReset:boolean;
  /** Contiguous, full-frame 8-bit luma before the detector's cadence filter.
   * The producer can reuse its buffer immediately after yielding this frame. */
  luma:Uint8Array;
  /** All local detections when available, before selecting the peak frame. */
  detections:readonly Person[];
}>;
type Window = {fromMs:number; toMs:number; motion:boolean; personNearDoor:boolean; simultaneous:boolean};
const unit=(n:number)=>Number.isFinite(n) && n>=0 && n<=1;

// Same normalized pixel coordinates and ray crossing as Inference market_access.
// The small margin is ONLY a request for more context at the edge of the door.
export function visitZoneContains(x:number,y:number,p:readonly Point[],margin=0) {
  let inside=false;
  for(let i=0,j=p.length-1;i<p.length;j=i++) {
    const a=p[j], b=p[i], dx=b.x-a.x, dy=b.y-a.y;
    if((a.y>y)!==(b.y>y) && x<a.x+dx*(y-a.y)/dy) inside=!inside;
    if(margin>0 && (dx || dy)) {
      const t=Math.max(0,Math.min(1,((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy)));
      if(Math.hypot(x-a.x-t*dx,y-a.y-t*dy)<=margin) return true;
    }
  }
  return inside;
}

function nearDoor(person:Person,p:readonly Point[]) {
  if(!person || !Array.isArray(person.box)) return false;
  const [left,top,right,bottom]=person.box;
  return person.class==="person" && unit(person.confidence) && person.confidence>=.55 &&
    person.box.length===4 && [left,top,right,bottom].every(unit) &&
    left<right && top<bottom && visitZoneContains((left+right)/2,bottom,p,.02);
}

function pixels(width:number,height:number,p:readonly Point[]) {
  const offsets:number[]=[];
  const xs=p.map(v=>v.x*width), ys=p.map(v=>v.y*height);
  const step=Math.max(1,Math.floor(Math.min(width/320,height/180)));
  const xmax=Math.ceil(Math.max(...xs)), ymax=Math.ceil(Math.max(...ys));
  for(let y=Math.floor(Math.min(...ys));y<ymax;y+=step) {
    for(let x=Math.floor(Math.min(...xs));x<xmax;x+=step) {
      if(visitZoneContains((x+.5)/width,(y+.5)/height,p)) offsets.push(y*width+x);
    }
  }
  return offsets;
}

const hold=(reason:string)=>({state:"hold",reason} as const);

/** Pure, clip-relative calibration kernel. No I/O, identification, access
 * evidence or payment decision. The live caller must use planDoorReview. */
export function measureDoorMotion(door:Door, durationMs:number, frames:Iterable<Frame>) {
  const p=door.polygon;
  if(!Number.isSafeInteger(durationMs) || durationMs<=0 || durationMs>3600000 ||
     (door.zone_type!=="entry" && door.zone_type!=="exit") || !Array.isArray(p) ||
     p.length<3 || p.length>128 || !p.every(v=>v && unit(v.x) && unit(v.y))) return hold("invalid_source");
  let previousAt=-1, width=0, height=0, samples=0, lastMotion=-Infinity;
  let offsets:number[]=[], previous=new Uint8Array();
  const windows:Window[]=[];
  for(const f of frames) {
    const t=f.atMs;
    if(!Number.isSafeInteger(t) || t<0 || t>=durationMs || t<=previousAt ||
       f.continuityReset!==false) return hold("discontinuity");
    if(t-Math.max(0,previousAt)>1000) return hold("insufficient_cadence");
    if(!Number.isSafeInteger(f.width) || !Number.isSafeInteger(f.height) ||
       f.width<=0 || f.height<=0 || !(f.luma instanceof Uint8Array) ||
       f.luma.length!==f.width*f.height || !Array.isArray(f.detections)) return hold("invalid_frame");
    if(!samples) {
      width=f.width; height=f.height;
      offsets=pixels(width,height,p);
      if(offsets.length<32) return hold("door_too_small");
      previous=new Uint8Array(offsets.length);
    }
    if(width!==f.width || height!==f.height) return hold("resolution_change");
    let changed=0;
    for(let i=0;i<offsets.length;i++) {
      const v=f.luma[offsets[i]];
      if(Math.abs(previous[i]-v)>24) changed++;
      previous[i]=v;
    }
    // Two local changes in quick succession reject a single light step.
    const active=samples>0 && changed>=offsets.length*.08;
    const motion=active && t-lastMotion<=1000;
    const onset=motion ? lastMotion : t;
    if(active) lastMotion=t;
    previousAt=t;
    samples++;
    const people=f.detections.filter(d=>nearDoor(d,p)).length;
    if(!motion && !people) continue;
    const fromMs=Math.max(0,onset-2000), toMs=Math.min(durationMs,t+3000);
    const last=windows.at(-1);
    if(last && last.toMs>=fromMs) {
      last.fromMs=Math.min(last.fromMs,fromMs);
      last.toMs=toMs;
      last.motion ||= motion;
      last.personNearDoor ||= people>0;
      last.simultaneous ||= people>1;
    } else windows.push({fromMs,toMs,motion,personNearDoor:people>0,simultaneous:people>1});
  }
  if(samples<3 || durationMs-previousAt>1000) return hold("insufficient_coverage");
  return {state:"review_only",samples,windows,
    selectedMs:windows.reduce((s,w)=>s+w.toMs-w.fromMs,0)} as const;
}

type DoorSource = FeedReference & Readonly<{
  video: VisitInputs;
  // Frozen zone and frames from the same validated local entrance adapter.
  door:Door; fromMs:number; toMs:number; frames:Iterable<Frame>;
}>;

/** Local, single-event selector. Never join across cuts, cameras or batches.
 * All timestamps in frames are relative to this event. */
export function planDoorReview(day:VisitDay,source:DoorSource) {
  if(day.mode!=="compare") return {state:"off"} as const;
  if(!matchesVisitFeed(day,source,"entrance")) return hold("entrance_mismatch");
  if(!visitDayCoverage(day,source.video).entrance.contains(source)) return hold("unverified_interval");
  const result=measureDoorMotion(source.door,source.toMs-source.fromMs,source.frames);
  if(result.state==="hold") return result;
  return {...result,assessmentKey:day.plan.scope.assessmentKey,
    windows:result.windows.map(w=>({...w,fromMs:source.fromMs+w.fromMs,toMs:source.fromMs+w.toMs}))};
}

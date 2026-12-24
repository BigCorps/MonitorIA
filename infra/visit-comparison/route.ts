/** Calibrated review cues from one wide-angle clip. No sale data, no
 * cross-clip identity, no inventory delta. Input is full-range YUV444P. */
import {visitZoneContains} from "../../src/lib/visit-door";

export const width=176,height=120,cadence=6,plane=width*height;
type Polygon=readonly {x:number;y:number}[];
type Zones={shelf:Polygon;cooler:Polygon;aisle:Polygon};
export type Hint={
  kind:"shelf"|"cooler"|"aisle_detail"|"overhead_detail";
  region?:"approach"|"passage"|"both";
  start:number;end:number;at:number;samples:number;
  pattern:"scene_restored"|"scene_changed"|"moving_green_detail";
};
const ms=(i:number)=>Math.round(1000*i/cadence);

function median(v:number[]) {
  v.sort((a,b)=>a-b);
  return v[v.length>>1];
}

export function regions(p:Polygon) {
  const result:number[]=[];
  for(let i=0;i<plane;i++) if(visitZoneContains((i%width+.5)/width,
    (Math.floor(i/width)+.5)/height,p)) result.push(i);
  return result;
}

// Locate a bounded excursion from the fixture's usual appearance. Compare
// local medians before and after; "restored" cannot establish a returned item.
function fixture(frames:Uint8Array[], kind:"shelf"|"cooler", poly:Polygon) {
  const n=frames.length;
  const pixels=regions(poly);
  if(!pixels.length) throw Error("invalid_polygon");
  const shelf=kind==="shelf";
  // Calibrated for a left shelf and a right cooler. Use the inward-facing
  // band of the fixture, excluding the top signage and bottom of the picture.
  const bounds=new Int16Array(height).fill(shelf?-1:width);
  for(const i of pixels) {
    const y=Math.floor(i/width);
    bounds[y]=(shelf?Math.max:Math.min)(bounds[y],i%width);
  }
  const roi=pixels.filter(i=>{
    const y=Math.floor(i/width);
    const depth=(bounds[y]-i%width)*(shelf?1:-1);
    return y>=height*.32 && y<height*.83 && depth>(shelf?3:1) && depth<=(shelf?26:34);
  });
  const out:Hint[]=[];
  if(roi.length<200||n<12) return out;
  const yAt=(i:number,j:number)=>frames[i][j];
  const reference=roi.map(j=>median(Array.from({length:17},(_,k)=>yAt(Math.round(k*(n-1)/16),j))));
  const fraction=shelf ? .038 : .14, level=shelf?28:40;
  let start=-1,end=-1,best=-1,peak=0,hits=0;
  const seen=new Set<number>();
  function finish(){
    if(start>=cadence && end+cadence<n && hits>=5 && end-start<14*cadence &&
      hits>=(end-start+1)*.7 && peak<roi.length*.8) {
      let restored=0,touched=0;
      const mid=(idx:number,j:number)=>median([yAt(idx-1,j),yAt(idx,j),yAt(idx+1,j)]);
      for(const j of roi) {
        const before=mid(start-4,j);
        if(Math.abs(before-yAt(best,j))<=level) continue;
        touched++;
        if(Math.abs(before-mid(end+4,j))<18) restored++;
      }
      if(touched>=roi.length*fraction && (!shelf || touched<=roi.length*.14)) out.push({kind,start:ms(start),end:ms(end),at:ms(best),
        samples:hits,pattern:restored>=.75*touched?"scene_restored":"scene_changed"});
    }
    start=end=best=-1;
    peak=hits=0;
    seen.clear();
  }
  for(let i=0;i<n;i++){
    let active=0,signature=0;
    for(let k=0;k<roi.length;k++){
      const value=yAt(i,roi[k]);
      if(Math.abs(value-reference[k])>level) active++;
      signature=(Math.imul(31,signature)+value)|0;
    }
    if(active<roi.length*fraction) continue;
    if(i-end>3 && start>=0) finish();
    if(seen.has(signature)) continue;
    seen.add(signature);
    if(start<0) start=i;
    end=i;
    hits++;
    if(active>peak) {peak=active;best=i;}
  }
  finish();
  return out;
}

// Compact chromatic mark advancing in the aisle. Abstain on dispersed pixels
// (reflections, multiple marks) or static accessories. Never bridge a gap.
function detail(polygon:Polygon) {
  const roi=regions(polygon);
  const out:Hint[]=[];
  let run:{i:number;x:number;y:number}[]=[];
  function finish(){
    if(run.length>=4) {
      const a=run[0],b=run[run.length-1];
      const unique=new Set(run.map(p=>p.x+","+p.y));
      if(unique.size>=4 && Math.hypot(b.x-a.x,b.y-a.y)>=3) out.push({kind:"aisle_detail",start:ms(a.i),end:ms(b.i),
        at:ms(run[run.length>>1].i),samples:run.length,pattern:"moving_green_detail"});
    }
    run=[];
  }
  function add(bytes:Uint8Array,i:number){
    // Isolated pixels from other belongings must not move a mark's centroid.
    const marks:number[]=[];
    for(const j of roi) {
      if(bytes[j]<100||bytes[plane+j]>=121||bytes[2*plane+j]>=118) continue;
      marks.push(j);
      if(marks.length>70) break;
    }
    if(marks.length<5 || marks.length>70) {finish();return;}
    const cluster=marks.filter(v=>marks.filter(w=>Math.abs(v%width-w%width)<=7 &&
      Math.abs(Math.floor(v/width)-Math.floor(w/width))<=7).length>=5);
    if(cluster.length<5 || marks.length-cluster.length>=5) {finish();return;}
    const xs=cluster.map(v=>v%width),ys=cluster.map(v=>Math.floor(v/width));
    if(Math.max(...xs)-Math.min(...xs)>12||Math.max(...ys)-Math.min(...ys)>12) {finish();return;}
    const x=xs.reduce((a,b)=>a+b)/xs.length,y=ys.reduce((a,b)=>a+b)/ys.length;
    const last=run[run.length-1];
    if(last && Math.hypot(x-last.x,y-last.y)>9) finish();
    run.push({i,x,y});
  }
  return {add,collect(){finish();return out;}};
}

/** One decode per clip. Keep only the original luma budget for door and
 * fixture motion. Discard both chroma planes immediately after each frame. */
export function wideReader(zones:Zones) {
  const frames:Uint8Array[]=[];
  const buffer=new Uint8Array(3*plane);
  const marker=detail(zones.aisle);
  let offset=0;
  function push(chunk:Uint8Array) {
    for(let pos=0;pos<chunk.length;) {
      const size=Math.min(buffer.length-offset,chunk.length-pos);
      buffer.set(chunk.subarray(pos,pos+size),offset);
      offset+=size;
      pos+=size;
      if(offset===buffer.length) {
        if((frames.length+1)*plane>96*1024*1024) throw Error("wide_clip_too_long");
        marker.add(buffer,frames.length);
        frames.push(buffer.slice(0,plane));
        offset=0;
      }
    }
  }
  function collect() {
    if(!frames.length||offset) throw Error("invalid_raster");
    const hints=[...fixture(frames,"shelf",zones.shelf),...fixture(frames,"cooler",zones.cooler),
      ...marker.collect()].sort((a,b)=>a.start-b.start);
    return {frames,hints};
  }
  return {push,collect};
}

export type ClipHint=Hint & {clip:number};

/** A short list of instants to inspect together. Never pick a closest match.
 * Preserve the clip boundary within a view and all competing hints across views. */
export function reviewNeighbors(hints:readonly ClipHint[]) {
  const nearby=hints.map(()=>({nextInAisle:[] as number[],otherView:[] as number[]}));
  for(let i=0;i<hints.length;i++) {
    const a=hints[i];
    if(i && a.start<hints[i-1].start) throw Error("unsorted_hints");
    for(let j=i+1;j<hints.length;j++) {
      const b=hints[j];
      if(b.start>a.end+10000) break;
      if((a.kind==="cooler"||a.kind==="shelf") && b.kind==="aisle_detail" &&
        b.clip===a.clip && b.start>=a.end && b.start-a.end<=4000) nearby[i].nextInAisle.push(j);
      if(((a.kind==="overhead_detail"&&b.kind==="aisle_detail")||
          (a.kind==="aisle_detail"&&b.kind==="overhead_detail")) && Math.abs(a.at-b.at)<=10000) {
        nearby[i].otherView.push(j);
        nearby[j].otherView.push(i);
      }
    }
  }
  return nearby;
}

// Baskets can be interrupted or outside the clip but still compete for an instant.
// Report multiplicity only. No person, item or payment assignment is made.
export function indexHintTimes(hints:readonly ClipHint[],times:readonly number[],span:number) {
  const ids=hints.map((_,id)=>id).sort((i,j)=>hints[i].at-hints[j].at);
  const ordered=[...times].sort((a,b)=>a-b);
  const matches=hints.map(()=>0);
  let left=0,right=0;
  for(const id of ids) {
    const t=hints[id].at;
    while(left<ordered.length && ordered[left]<t-span) left++;
    while(right<ordered.length && ordered[right]<=t+span) right++;
    matches[id]=right-left;
  }
  function forTime(t:number) {
    let lo=0,hi=ids.length;
    while(lo<hi) {
      const mid=lo+((hi-lo)>>1);
      if(hints[ids[mid]].at<t-span) lo=mid+1; else hi=mid;
    }
    const out:number[]=[];
    for(let i=lo;i<ids.length&&hints[ids[i]].at<=t+span;i++) out.push(ids[i]);
    return out;
  }
  return {matches,forTime};
}

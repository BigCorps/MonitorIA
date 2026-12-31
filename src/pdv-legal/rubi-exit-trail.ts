import {z} from "zod";
import {resolveMarketVisualScope} from "../lib/dreams-market-visual-pilot";
import {matchesProductAnchor,productRequest,productSample,type productContext} from "./rubi-product-review";
import type {StationObservation} from "./rubi-station-evidence";

// The current detector has an interior and one threshold, no exterior.
// Keep the observations separate. No trajectory of a physical unit, person
// identity, exit, payment, inventory delta or cross-camera match is issued.
type Bound=NonNullable<ReturnType<typeof productContext>> & {eventId?:string};
type Sample=Bound["native"]["samples"][number];
export type ExitAnchor=Readonly<{
 agentEventId:string;captureSessionId:string;profileRevision:string;
 frameId:string;frameDigest:string;capturedAt:string;
}>;
export type ExitTrail=Readonly<{
 fromMs:number;doorFromMs:number;lastMs:number;
 removalAtMs:number|null;handsAtMs:number|null;doorHands:number|null;
}>;

const uuid=z.string().uuid(),revision=z.string().regex(/^[a-f0-9]{64}$/);
const coordinate=z.number().finite().min(0).max(1);
const polygon=z.array(z.object({x:coordinate,y:coordinate})).min(3).max(50);
const geometry=z.object({
 cameraId:uuid,profileId:uuid,profileVersion:z.literal(6),profileRevision:revision,
 monitoringGoals:z.array(z.string().max(300)).min(1).max(30),
 zones:z.array(z.object({id:uuid,type:z.string(),personRoleHint:z.string().optional(),polygon})).min(2).max(50),
});
// productContext already verified the immutable wire, event, capture session,
// source revision, time bounds and retention. Read additional native fields
// only from that same parent, never from a submitted zone or a browser.
const native=z.object({
 organizationId:uuid,cameraId:uuid,profileId:uuid,profileVersion:z.literal(6),profileRevision:revision,
 agentEventId:uuid,captureSessionId:uuid,startedAt:z.string(),endedAt:z.string(),
 reviewCounts:z.object({concurrent:z.literal(0),outward:z.literal(1),inward:z.number().int().min(0).max(1),
  near:z.number().int().min(2),person_frames:z.number().int().min(4)}),
 reviewSpans:z.array(z.tuple([z.number().finite(),z.number().finite()])).min(1).max(4096),
});
type Point=z.infer<typeof polygon>[number];
const same=(a:Point,b:Point)=>a.x===b.x&&a.y===b.y;
function validPolygon(points:Point[]){
 const area=points.reduce((n,a,i)=>{
  const b=points[(i+1)%points.length];
  return n+a.x*b.y-a.y*b.x;
 },0);
 return area!==0&&new Set(points.map(p=>p.x+","+p.y)).size===points.length;
}
// The v6 aisle and threshold have an exact shared edge. Do not bridge
// disjoint zones using their names, approximate proximity or search margins.
function adjacent(a:Point[],b:Point[]){
 return a.some((p,j)=>{
  const q=a[(j+1)%a.length];
  return b.some((r,k)=>same(p,r)&&same(q,b[(k+1)%b.length])||
    same(q,r)&&same(p,b[(k+1)%b.length]));
 });
}
const time=(s:Sample)=>Date.parse(s[2]);
const zone=(s:Sample)=>s[4][0];
const usable=(s:Sample)=>s[3]==="one_usable_zone_sample";
const sustained=(rows:Sample[])=>rows.length>=2&&time(rows[rows.length-1])-time(rows[0])>=400;

// Match the native access reader's sustained runs and two-second cadence.
// The outward counter is aggregate. Only retain a single uninterrupted,
// exclusive interior-to-door approach consistent with that counter.
function approach(ctx:Bound,frozen:unknown){
 const p=geometry.safeParse(frozen),v=native.safeParse(ctx.native);
 if(!p.success||!v.success)return null;
 const f=p.data,d=v.data,r=d.reviewCounts;
 if(f.cameraId!==d.cameraId||f.profileId!==d.profileId||f.profileRevision!==d.profileRevision||
    d.profileRevision!==ctx.i.profileRevision||d.agentEventId!==ctx.i.agentEventId||
    d.captureSessionId!==ctx.i.captureSessionId||r.near>r.person_frames||d.reviewSpans.length>r.near||
    new Set(f.zones.map(z=>z.id)).size!==f.zones.length||f.zones.some(z=>!validPolygon(z.polygon)))return null;
 const visual=resolveMarketVisualScope(d.organizationId,d.cameraId,f);
 if(!visual||visual.accessZoneIds.length!==1)return null;
 const door=f.zones.find(z=>z.id===visual.accessZoneIds[0]);
 if(!door)return null;
 const inside=new Set(visual.interiorZoneIds);
 const rows=ctx.native.samples;
 const begin=rows.findIndex(usable);
 if(begin<0)return null;
 const run=rows.slice(begin,begin+r.person_frames);
 if(run.length!==r.person_frames||rows.slice(begin+run.length).some(usable)||
    new Set(run.map(s=>s[1])).size!==run.length||
    run.some((s,k)=>!usable(s)||(!inside.has(zone(s))&&zone(s)!==door.id)||
     (k>0&&(!s[5]||time(s)-time(run[k-1])>2000))))return null;
 // A prior door-to-interior leg can belong to this same continuous run.
 // Any later return to the interior or another approach is ambiguous.
 const first=run.findIndex(s=>inside.has(zone(s)));
 if(first<0||(r.inward===1&&!sustained(run.slice(0,first))))return null;
 const split=run.findIndex((s,k)=>k>first&&zone(s)===door.id);
 if(split<0)return null;
 const threshold=run.slice(split),interior=run.slice(first,split);
 if(!sustained(threshold)||threshold.some(s=>zone(s)!==door.id)||threshold.length>r.near)return null;
 const lastInside=zone(run[split-1]);
 let aisle=split-1;
 while(aisle>first&&zone(run[aisle-1])===lastInside)aisle--;
 const approachZone=f.zones.find(z=>z.id===lastInside);
 if(!approachZone||!adjacent(approachZone.polygon,door.polygon)||!sustained(run.slice(aisle,split)))return null;
 const doorFromMs=time(threshold[0]),lastMs=time(threshold[threshold.length-1]);
 if(lastMs-time(run[aisle])<2000||!d.reviewSpans.some(([a,b])=>Math.floor(a*1000)<=doorFromMs&&Math.ceil(b*1000)>=lastMs))return null;
 return {interior,threshold,doorFromMs,lastMs,approachMs:time(run[aisle]),d};
}
type Approach=NonNullable<ReturnType<typeof approach>>;

function readProduct(ctx:Bound,raw?:string|null){
 if(!raw)return null;
 const batch=productRequest(raw),sample=productSample(raw,ctx);
 if(!batch||"probe" in batch||!sample||sample.hands===null)return null;
 return {at:sample.atMs,units:sample.hands,batch};
}
type Product=NonNullable<ReturnType<typeof readProduct>>;

// A product frame is a separate masked image. Its JPEG digest cannot be
// compared to a detector-frame digest. The exact native anchor binds a batch,
// and at least two agreeing GERAL readings must fall in the supported run.
function supported(p:Product,rows:Sample[]){
 const a=p.batch.anchor;
 if(!rows.some(s=>s[0]===a.frameId&&s[1]===a.frameDigest&&s[2]===a.capturedAt))return false;
 const from=time(rows[0]),to=time(rows[rows.length-1]);
 return p.batch.frames.general.filter(f=>f.confidence>=.8&&f.units===p.units&&
  from<=Date.parse(f.at)&&Date.parse(f.at)<=to).length>=2;
}

function target(ctx:Bound,t:Approach,initial:Product):ExitAnchor|null{
 if(!supported(initial,t.interior))return null;
 // Single deterministic probe per event. Exclude the original three-frame
 // window, and require space for another supporting reading at the door.
 const center=(t.doorFromMs+t.lastMs)/2;
 let best:ExitAnchor|null=null,distance=Infinity;
 for(const row of t.threshold){
  const at=time(row),delta=Math.abs(at-center);
  if(at<=initial.at+2000||delta>=distance||at-1000<Date.parse(t.d.startedAt)||at+1000>Date.parse(t.d.endedAt)||
     (at-1000<t.doorFromMs&&at+1000>t.lastMs))continue;
  const {agentEventId,captureSessionId,profileRevision}=ctx.i;
  const a={agentEventId,captureSessionId,profileRevision,frameId:row[0],frameDigest:row[1],capturedAt:row[2]};
  if(matchesProductAnchor(a,ctx)){best=a;distance=delta;}
 }
 return best;
}

export function rubiDoorAnchor(ctx:Bound,frozen:unknown,productRaw:string):ExitAnchor|null{
 const t=approach(ctx,frozen),p=readProduct(ctx,productRaw);
 return t&&p?target(ctx,t,p):null;
}

function doorCount(ctx:Bound,t:Approach,initial:Product,raw?:string|null){
 if(supported(initial,t.threshold))return initial.units;
 if(!raw)return null;
 const expected=target(ctx,t,initial),p=readProduct(ctx,raw);
 if(!expected||!p||p.batch.anchor.frameId!==expected.frameId||!supported(p,t.threshold))return null;
 const all=(x:Product)=>[...x.batch.frames.general,...x.batch.frames.checkout].map(f=>f.digest);
 if(new Set([...all(initial),...all(p)]).size!==12)return null;
 return p.units;
}

// Only pass the scoped server projection produced from this exact event.
// Competing or missing markers never become a zero count or a checked exit.
export function rubiExitTrail(ctx:Bound,frozen:unknown,observation:StationObservation,
 productRaw?:string|null,doorRaw?:string|null):ExitTrail|null{
 const t=approach(ctx,frozen);
 if(!t||(ctx.eventId!==undefined&&ctx.eventId!==observation.eventId)||
    observation.startedAt!==t.d.startedAt||observation.endedAt!==t.d.endedAt||
    observation.sampleCount!==ctx.native.samples.length||
    // Search margins are half-open and may be clipped exactly at the event
    // end. The native wire can still contain a real sample at that endpoint.
    !observation.doorWindows?.some(w=>w.fromMs<=t.doorFromMs&&
      (t.lastMs<w.toMs||(t.lastMs===ctx.until&&w.toMs===ctx.until))))return null;
 const p=readProduct(ctx,productRaw);
 const handsAtMs=p&&supported(p,t.interior)?p.at:null;
 const doorHands=p?doorCount(ctx,t,p,doorRaw):null;
 const cue=observation.stationWindow;
 const removal=cue?.kind==="remove"&&cue.toMs-1<=(handsAtMs??t.doorFromMs-1)&&
  t.interior.some(s=>time(s)===cue.fromMs)&&t.interior.some(s=>time(s)===cue.toMs-1);
 const removalAtMs=removal?cue!.toMs-1:null;
 if(removalAtMs===null&&handsAtMs===null&&doorHands===null)return null;
 return {fromMs:removal?cue!.fromMs:handsAtMs??t.approachMs,
  doorFromMs:t.doorFromMs,lastMs:t.lastMs,removalAtMs,handsAtMs,doorHands};
}

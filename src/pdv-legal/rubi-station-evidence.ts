import {z} from "zod";
import {stationGestureHint} from "../lib/visit-local-actions";
import {resolveMarketVisualScope} from "../lib/dreams-market-visual-pilot";
import {reviewObservation,type ReviewScope,type ReviewEvent,type ReviewIngestion,type ReviewObservation} from "./rubi-observation-review";

type StationWindow=Readonly<{fromMs:number;toMs:number}>;
export type StationObservation=ReviewObservation & Readonly<{stationWindow?:StationWindow & {kind?:"remove"|"return"};doorWindows?:readonly StationWindow[]}>;

// This is only a timestamp on the entrance detector's own timeline.
// No VisitInputs, access proof, inventory or calibrated second angle is issued.
// The station can combine access and product anchors. A mixed set cannot
// identify which three images went to Qwen in the pending receipt.
const pending=z.object({
 eventId:z.string().uuid(),profileRevision:z.string().regex(/^[a-f0-9]{64}$/),
 resolution:z.literal("local"),reason:z.literal("market_review_pending"),
 metrics:z.object({
  durationMs:z.number().int().positive().max(900000),qwen:z.literal("inconclusive"),qwenCalls:z.literal(1),
  coverage:z.object({frames:z.number().int().min(3).max(1536),sampledMs:z.number().int().positive().max(900000),gaps:z.array(z.string()).length(0)}),
 }),
 anchors:z.array(z.object({frameId:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/),
  capturedAt:z.string().datetime({offset:true})})).length(3),
});

const gesture=pending.extend({
 resolution:z.literal("qwen"),reason:z.literal("qwen_supported_candidate"),
 metrics:pending.shape.metrics.extend({qwen:z.literal("completed")}),
 anchors:pending.shape.anchors.element.array().min(3).max(6),
 canonical:z.object({
  primaryEventType:z.enum(["object_removed","object_moved"]),requiresReview:z.literal(true),
  tags:z.array(z.string().max(200)).max(30),reviewReasons:z.array(z.string().max(300)).max(80),
  people:z.array(z.unknown()).max(50),objects:z.array(z.unknown()).max(80),
  observations:z.array(z.unknown()).max(80),entityRelations:z.array(z.unknown()).max(80),
 }),
 frozen:z.object({
  mode:z.enum(["live","shadow"]),fallback:z.string().nullish(),
  profileId:z.string().uuid(),profileVersion:z.number().int().positive(),profileRevision:z.string(),
  cameraId:z.string().uuid(),monitoringGoals:z.array(z.string()).max(30),
  zones:z.array(z.object({id:z.string().uuid(),type:z.string(),personRoleHint:z.string().optional(),description:z.string().optional()})).max(50),
 }),
});
const station=z.discriminatedUnion("reason",[pending,gesture]);

type DetectorRecord={
 samples:[string,string,string,string,string[],boolean][];
 reviewCounts:{near:number;person_frames:number;concurrent:number};
 reviewSpans:[number,number][];
};

// The authorized observer groups nearby doorway sightings with up to 2s
// before and 3s after. Clip the search margins to this observed interval.
// A span is compatible with a person turning back or a group by the door.
function doorRanges(record:DetectorRecord,obs:ReviewObservation,endMs:number){
 const {near,person_frames,concurrent}=record.reviewCounts;
 if(!near||concurrent>near||near>person_frames||person_frames>obs.sampleCount||
    !record.reviewSpans.length||record.reviewSpans.length>near)return;
 const out:StationWindow[]=[];
 const first=Date.parse(obs.startedAt),last=Date.parse(obs.endedAt);
 let index=0,previous=-Infinity;
 for(const [a,b] of record.reviewSpans){
  const fromMs=Math.max(first,Math.floor(a*1000)),toMs=Math.min(last+1,endMs,Math.ceil(b*1000));
  if(a<=previous||a>=b||a*1000<first-2001||b*1000>last+3001||fromMs>=toMs)return;
  while(index<record.samples.length&&Date.parse(record.samples[index][2])<fromMs)index++;
  if(index>=record.samples.length||Date.parse(record.samples[index][2])>=toMs)return;
  previous=b;
  out.push({fromMs,toMs});
 }
 return out;
}

// Keep any sub-millisecond component of the detector clock during a join.
const fraction=(iso:string)=>(iso.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/)?.[1]??"").slice(3).replace(/0+$/,"");

function gestureWindow(data:z.infer<typeof gesture>,record:DetectorRecord,s:ReviewScope,e:ReviewEvent,i:ReviewIngestion){
 const f=data.frozen;
 // A live station can fall back to the ordinary route. Such a result is
 // still metadata for this private search, never a verified action.
 if((f.mode==="shadow"?f.fallback!=="market_selective":f.fallback!=null)||
    f.cameraId!==s.cameraId||f.profileId!==s.profileId||f.profileVersion!==e.profileVersion||
    f.profileRevision!==i.profileRevision||new Set(f.zones.map(z=>z.id)).size!==f.zones.length)return;
 const scope=resolveMarketVisualScope(s.organizationId,s.cameraId,f);
 if(!scope)return;
 const cue=stationGestureHint({eventId:i.agentEventId,profileRevision:i.profileRevision,
  fromMs:Date.parse(i.startedAt),toMs:Date.parse(i.endedAt),ordinaryResult:data});
 if(!cue)return;
 // The native candidate's zone describes the feet, not the product. Require
 // an uninterrupted, single local track through eligible interior zones.
 const interior=new Set(scope.interiorZoneIds);
 for(const z of f.zones)if(z.type==="general"&&z.description?.toLowerCase().includes("[monitoria:mercadorias]"))interior.add(z.id);
 let previous:number|undefined;
 for(const [,,at,state,zones,same] of record.samples){
  const t=Date.parse(at);
  if(t<cue.fromMs||t>=cue.toMs)continue;
  if(state!=="one_usable_zone_sample"||!interior.has(zones[0])||
     (previous!==undefined&&(!same||t-previous>2000))||
     (t===cue.toMs-1&&zones[0]!==cue.zone))return;
  previous=t;
 }
 if(previous!==cue.toMs-1)return;
 return {kind:cue.action,fromMs:cue.fromMs,toMs:cue.toMs};
}

/** One authorized read from the observation store and the original station
 * metadata for the same scoped analysis job. Never consume a UI-supplied
 * source. The native observer and the station read the same detector frames.
 * Missing metadata cannot hide an otherwise valid observation. */
export function rubiStationObservation(raw:string,s:ReviewScope,e:ReviewEvent,i:ReviewIngestion,
 source:unknown,now=Date.now()):StationObservation|null{
 const base=reviewObservation(raw,s,e,i,now);
 if(!base)return null;
 const record=JSON.parse(raw) as DetectorRecord;
 const doorWindows=doorRanges(record,base,Date.parse(i.endedAt));
 const observation=doorWindows?{...base,doorWindows}:base;
 const parsed=station.safeParse(source);
 if(!parsed.success)return observation;
 const {eventId,profileRevision,metrics,anchors}=parsed.data;
 const start=Date.parse(i.startedAt),end=Date.parse(i.endedAt);
 const {frames,sampledMs}=metrics.coverage;
 if(eventId!==i.agentEventId||profileRevision!==i.profileRevision||Math.abs(metrics.durationMs-(end-start))>1||
  frames!==observation.sampleCount||Math.abs(sampledMs-(Date.parse(observation.endedAt)-Date.parse(observation.startedAt)))>1||
  new Set(anchors.map(a=>a.sha256)).size!==anchors.length||new Set(anchors.map(a=>a.frameId)).size!==anchors.length)return observation;
 const [first,middle,last]=anchors.map(a=>Date.parse(a.capturedAt));
 if(parsed.data.reason==="market_review_pending"&&
    !(start<=first&&first<middle&&middle<last&&last<end&&last-first>=2000&&last-first<=8000))return observation;
 // reviewObservation already checked the immutable wire, active tuple and
 // frame order. Match every supplied reference, including any access anchors.
 const {samples}=record;
 let matched=0;
 for(const [id,digest,at] of samples){
  const a=anchors[matched];
  if(id!==a.frameId)continue;
  if(digest!==a.sha256||Date.parse(at)!==Date.parse(a.capturedAt)||fraction(at)!==fraction(a.capturedAt))return observation;
  if(++matched===anchors.length){
   const stationWindow=parsed.data.reason==="market_review_pending"?{fromMs:first,toMs:last+1}:
    gestureWindow(parsed.data,record,s,e,i);
   return stationWindow?{...observation,stationWindow}:observation;
  }
 }
 return observation;
}

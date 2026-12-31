import {z} from "zod";
import {reviewObservation,type ReviewScope,type ReviewEvent,type ReviewIngestion,type ReviewObservation} from "./rubi-observation-review";

type StationWindow=Readonly<{fromMs:number;toMs:number}>;
export type StationObservation=ReviewObservation & Readonly<{stationWindow?:StationWindow;doorWindows?:readonly StationWindow[]}>;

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

type DetectorRecord={
 samples:[string,string,string,...unknown[]][];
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
 const parsed=pending.safeParse(source);
 if(!parsed.success)return observation;
 const {eventId,profileRevision,metrics,anchors}=parsed.data;
 const start=Date.parse(i.startedAt),end=Date.parse(i.endedAt);
 const {frames,sampledMs}=metrics.coverage;
 if(eventId!==i.agentEventId||profileRevision!==i.profileRevision||Math.abs(metrics.durationMs-(end-start))>1||
  frames!==observation.sampleCount||Math.abs(sampledMs-(Date.parse(observation.endedAt)-Date.parse(observation.startedAt)))>1||
  new Set(anchors.map(a=>a.sha256)).size!==3||new Set(anchors.map(a=>a.frameId)).size!==3)return observation;
 const [first,middle,last]=anchors.map(a=>Date.parse(a.capturedAt));
 if(!(start<=first&&first<middle&&middle<last&&last<end&&last-first>=2000&&last-first<=8000))return observation;
 // reviewObservation already checked the immutable wire, active tuple and
 // frame order. Match all three original frame references, never proximity.
 const {samples}=record;
 let matched=0;
 for(const [id,digest,at] of samples){
  const a=anchors[matched];
  if(id!==a.frameId)continue;
  if(digest!==a.sha256||Date.parse(at)!==Date.parse(a.capturedAt))return observation;
  if(++matched===3)return {...observation,stationWindow:{fromMs:first,toMs:last+1}};
 }
 return observation;
}

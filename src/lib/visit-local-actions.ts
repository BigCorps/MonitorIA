import { z } from "zod";
import { matchesVisitFeed, visitDayCoverage, type FeedReference, type VisitDay, type VisitInputs } from "./visit-day";

export type LocalActionSource = FeedReference & Readonly<{
  video:VisitInputs; eventId:string; fromMs:number; toMs:number;
  provenance:"local_verified"|"station_metadata"|"unknown"; ordinaryResult:unknown;
}>;

const uuid=z.string().uuid(), digest=z.string().regex(/^[a-f0-9]{64}$/);
const confidence=z.number().min(0).max(1);
const track=z.object({localTrackId:z.string().min(1).nullable(),confidence});
const timed=z.object({zoneIds:z.array(z.string()).optional(),offsetSeconds:z.number().min(0).max(3600),confidence});
const relation=timed.extend({subjectType:z.string(),subjectTrackId:z.string().nullish(),
  objectType:z.string(),objectTrackId:z.string().nullish(),relationType:z.string()});

// Only the subset needed from a qualified receipt. The bridge persists the
// original result, separately from the public normalized event/checkpoint.
const base=z.object({
  eventId:uuid, profileRevision:digest,
  anchors:z.array(z.object({frameId:uuid,capturedAt:z.string().datetime({offset:true}),sha256:digest})).min(3).max(6),
  metrics:z.object({durationMs:z.number().int(),qwen:z.enum(["completed","inconclusive"]),qwenCalls:z.literal(1),
    coverage:z.object({frames:z.number().int(),sampledMs:z.number().int(),gaps:z.array(z.string()).max(0)})}),
});
const receipt=z.discriminatedUnion("reason",[base.extend({
  resolution:z.literal("local"), reason:z.literal("market_review_pending")
}),base.extend({
  resolution:z.literal("qwen"), reason:z.literal("qwen_supported_candidate"),
  canonical:z.object({
    primaryEventType:z.string(), tags:z.array(z.string()),requiresReview:z.literal(true),reviewReasons:z.array(z.string()),
    people:z.array(track),objects:z.array(track.extend({state:z.string().nullish(),zoneIds:z.array(z.string()).optional(),label:z.string().nullish()})),
    entityRelations:z.array(relation),observations:z.array(timed.extend({type:z.string()})),
  }),
})]);
const hold=(reason:string)=>({state:"hold",reason} as const);
const removal="market_merchandise_removal_review", returned="market_merchandise_return_review";

/** Single event_ingestions row. Use agent_event_id and the original started_at,
 * ended_at. Only the trusted local adapter may set local_verified after
 * authenticating the receipt, its frozen profile, scope and permitted use.
 * Neither a raw shadow record nor an untrusted tag supplies this provenance. */
export function reviewLocalActions(day:VisitDay,source:LocalActionSource) {
  if(day.mode!=="compare") return {state:"off"} as const;
  if(!["local_verified","station_metadata"].includes(source.provenance) ||
     !matchesVisitFeed(day,source,"entrance")) return hold("unqualified_source");
  let coverage;
  try {
    coverage=visitDayCoverage(day,source.video);
    if(!coverage.entrance.contains(source)) return hold("unverified_interval");
  } catch { return hold("unverified_interval"); }
  const checked=checkReceipt(source);
  if(checked.state==="hold")return checked;
  const {data,times}=checked;
  const {eventId,metrics}=data;
  // Only retain a time reference for inconclusive station metadata. There is
  // no action, actor, item, qualified chapter or inference request here.
  if(data.reason==="market_review_pending") {
    if(metrics.qwen!=="inconclusive" || times.length!==3 || times[2]-times[0]<2000 ||
       times[2]-times[0]>8000) return hold("uncertain_anchors");
    const range={fromMs:times[0],toMs:times[2]+1};
    if(!coverage.checkout.contains(range)) return hold("unverified_interval");
    return {state:"locate_only",assessmentKey:day.plan.scope.assessmentKey,eventId,range} as const;
  }
  if(source.provenance!=="local_verified" || metrics.qwen!=="completed") return hold("unqualified_source");
  const cue=checkSequence(data,times,source.fromMs);
  if(cue.state==="hold")return cue;
  const {action,fromMs,toMs}=cue;
  // Half-open interval includes the last anchor. No product, actor or zone
  // identity leaves this adapter. The producer's zone describes the actor's feet.
  return {state:"review_only",assessmentKey:day.plan.scope.assessmentKey,
    windows:[{eventId,action,fromMs,toMs}]} as const;
}

type StationSource=Pick<LocalActionSource,"eventId"|"profileRevision"|"fromMs"|"toMs"|"ordinaryResult">;

// A receipt can be structurally consistent without having a grant to publish
// an action. Authorization and synchronized video remain in reviewLocalActions.
function checkReceipt(source:StationSource){
  const result=receipt.safeParse(source.ordinaryResult);
  if(!result.success) return hold("incomplete_receipt");
  const {eventId,profileRevision,metrics,anchors}=result.data;
  const {fromMs,toMs}=source,duration=toMs-fromMs;
  if(eventId!==source.eventId || profileRevision!==source.profileRevision ||
     Math.abs(metrics.durationMs-duration)>1 || metrics.coverage.frames<anchors.length ||
     metrics.coverage.sampledMs>duration+1) return hold("receipt_mismatch");

  const times=anchors.map(a=>Date.parse(a.capturedAt));
  if(new Set(anchors.map(a=>a.frameId)).size!==anchors.length ||
     new Set(anchors.map(a=>a.sha256)).size!==anchors.length ||
     times.some((t,i)=>!Number.isFinite(t) || t<fromMs || t>=toMs || (i>0 && t<=times[i-1])) ||
     times[times.length-1]-times[0]>metrics.coverage.sampledMs+1) return hold("invalid_anchors");

  return {state:"parsed",data:result.data,times} as const;
}

function checkSequence(data:Extract<z.infer<typeof receipt>,{resolution:"qwen"}>,times:number[],fromMs:number){
  const {canonical:event,anchors}=data;
  const tags=event.tags.filter(t=>t.startsWith("market_merchandise_") || t.startsWith("market_concealment_"));
  if(tags.length!==1 || ![removal,returned].includes(tags[0]) ||
     !event.reviewReasons.includes("market_local_merchandise_candidate")) return hold("ambiguous_action");
  const action=tags[0]===removal?"remove" as const:"return" as const;
  const kind=action==="remove"?"object_removed":"object_moved";
  // A product handle identifies the first frame of this candidate only.
  // Other anchors can belong to an access transition in the same event.
  const products=event.objects.filter(o=>o.localTrackId?.startsWith("market-product-"));
  if(products.length!==1 || products[0].confidence<.8 || event.primaryEventType!==kind ||
     products[0].state!==(action==="remove"?"removed":"moved")) return hold("unsupported_object");
  const id=products[0].localTrackId;
  const first=anchors.findIndex(a=>"market-product-"+a.frameId===id);
  const relations=event.entityRelations.filter(r=>r.objectTrackId===id);
  const terminal=relations.find(r=>r.relationType===(action==="remove"?"removes":"places"));
  if(first<0 || !terminal?.subjectTrackId || relations.length!==(action==="remove"?1:2) ||
     relations.some(r=>r.subjectType!=="person" || r.objectType!=="object" || r.confidence<.8 ||
       r.subjectTrackId!==terminal.subjectTrackId)) return hold("unsupported_relation");
  const people=event.people.filter(p=>p.localTrackId===terminal.subjectTrackId);
  if(people.length!==1 || people[0].confidence<.8) return hold("ambiguous_actor");
  // Relation offsets are relative to the receipt start, not the first sample.
  const near=(ms:number,offset:number)=>Math.abs(ms-fromMs-offset*1000)<=1;
  const last=times.findIndex(t=>near(t,terminal.offsetSeconds));
  const observation=event.observations.find(o=>o.type===kind && o.confidence>=.8 && near(times[last],o.offsetSeconds));
  if(last<first+2 || times[last]-times[first]<2000 || times[last]-times[first]>8000 ||
     !observation ||
     (action==="return" && !relations.some(r=>r.relationType==="carries" && near(times[first],r.offsetSeconds))))
    return hold("unsupported_sequence");

  return {state:"candidate",action,fromMs:times[first],toMs:times[last]+1,
    product:products[0],relations,observation} as const;
}

// A private, single-camera search hint only. This does not mint local_verified,
// review_only or an inventory fact. The caller must independently bind the
// frozen profile, the exact detector frames and the actor's interior zone.
export function stationGestureHint(source:StationSource){
  const checked=checkReceipt(source);
  if(checked.state!=="parsed"||checked.data.resolution!=="qwen"||checked.data.metrics.qwen!=="completed")return null;
  const cue=checkSequence(checked.data,checked.times,source.fromMs);
  if(cue.state!=="candidate")return null;
  const {product,relations,observation,action,fromMs,toMs}=cue;
  // Only native labels produced by project_market_review. The object's local
  // handle is tied to one frame and is never a SKU or a durable identifier.
  if(!product.label||!["garrafa de produto","lata de produto","embalagem de produto","produto visível"].includes(product.label))return null;
  const zone=product.zoneIds?.[0];
  if(!zone||[product,observation,...relations].some(v=>v.zoneIds?.length!==1||v.zoneIds[0]!==zone))return null;
  return {action,fromMs,toMs,zone} as const;
}

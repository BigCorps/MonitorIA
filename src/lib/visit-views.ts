import { createHash } from "node:crypto";
import { corroborateCounterReview, type CounterReviewSample,
  type CounterWireSnapshot } from "../pdv-legal/counter-review-selection";
import { sameScope, type Scope } from "../pdv/visit-capabilities";
import { matchesVisitFeed, visitDayCoverage, type FeedReference, type VisitDay, type VisitInputs } from "./visit-day";
import { visitZoneContains } from "./visit-door";

type Point = Readonly<{x:number; y:number}>;
type Zone = Readonly<{id:string; zone_type:string; polygon:readonly Point[]}>;
type Profile = Readonly<{
  organizationId:string; cameraId:string; profileId:string; version:number; zones:readonly Zone[];
}>;
type Range = Readonly<{fromMs:number; toMs:number}>;
type Interaction = Range & Readonly<{
  id:string; zoneId:string; contact:Point; action:"reach"|"remove"|"return"; ambiguous:boolean;
}>;
type View = FeedReference & Readonly<{
  // Complete, original local snapshot in revision order. Never hash a subset.
  profile:Profile; interactions:readonly Interaction[]; complete:boolean;
}>;
type Item = Point & Readonly<{kind:"packaged_item"|"bottle_or_can"|"produce"; localId:string}>;
type CounterFrame = Readonly<{
  atMs:number; evidenceId:string; sha256:string; confidence:number; ambiguous:boolean;
  // Verified physical objects after local de-duplication within this frame.
  items:readonly Item[];
}>;
type Pair = Readonly<{entrance:string; checkout:string; overlap:"partial"|"same_fixture"}>;
export type VisitViews = Range & Readonly<{
  video:VisitInputs; entrance:View; checkout:View & {frames:readonly CounterFrame[]};
  // One bounded scene, one revision of the operator-approved physical links.
  mapping:Readonly<{scope:Scope; doorId:string; pairs:readonly Pair[];
    analysisZoneId:string; counter:{version:1; profileId:string; zoneId:string; polygonHash:string}}>;
  aligned:boolean;
}>;

const digest=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const validId=(s:string)=>typeof s==="string" && !!s.trim();
const point=(p:Point)=>p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
  p.x>=0 && p.x<=1 && p.y>=0 && p.y<=1;
const inside=(p:Point,z:Zone)=>point(p) && visitZoneContains(p.x,p.y,z.polygon);
const hold=(reason:string)=>({state:"hold",reason} as const);

function zones(view:View) {
  const p=view.profile;
  if(!p || p.cameraId!==view.cameraId || p.organizationId!==view.scope.organization ||
     !validId(p.profileId) || !Number.isSafeInteger(p.version) || p.version<1 ||
     digest(p)!==view.profileRevision || !Array.isArray(p.zones)) return null;
  const byId=new Map<string,Zone>();
  for(const z of p.zones) {
    if(!z || !validId(z.id) || byId.has(z.id) || !Array.isArray(z.polygon) ||
       z.polygon.length<3 || z.polygon.length>128 || !z.polygon.every(point)) return null;
    byId.set(z.id,z);
  }
  return byId;
}

function counterPeak(batch:VisitViews,zone:Zone,excluded:readonly Zone[]) {
  // The existing selector accepts up to 64 preselected frames per scene.
  if(batch.checkout.frames.length>64) return null;
  const frames:CounterReviewSample[]=[], raw:CounterWireSnapshot[]=[];
  const ids=new Set<string>();
  let previous=-1;
  for(const f of batch.checkout.frames) {
    if(!Number.isSafeInteger(f.atMs) || f.atMs<batch.fromMs || f.atMs>=batch.toMs || f.atMs<=previous ||
       !validId(f.evidenceId) || ids.has(f.evidenceId) || !/^[a-f0-9]{64}$/.test(f.sha256)) return null;
    ids.add(f.evidenceId);
    previous=f.atMs;
    if(f.ambiguous!==false || f.items.some(i=>!validId(i.localId) || !inside(i,zone) ||
         excluded.some(other=>inside(i,other))) ||
       new Set(f.items.map(i=>i.localId)).size!==f.items.length ||
       new Set(f.items.map(i=>JSON.stringify([i.x,i.y]))).size!==f.items.length) continue;
    frames.push({evidenceId:f.evidenceId,offsetMs:f.atMs-batch.fromMs,sha256:f.sha256,score:f.confidence});
    raw.push({frameNumber:frames.length,visibleItems:f.items.length,confidence:f.confidence,
      groups:f.items.map(i=>({kind:i.kind,count:1}))});
  }
  return corroborateCounterReview(raw,frames).count;
}

// All competing intervals block a unique match, even when their action is
// uncertain. Never select the closest person or invent a clock correction.
function pairsForReview(a:readonly Interaction[], b:readonly Interaction[], pair:Pair) {
  const left=a.filter(i=>i.zoneId===pair.entrance), right=b.filter(i=>i.zoneId===pair.checkout);
  const overlaps=(i:Interaction,j:Interaction)=>i.fromMs<j.toMs && j.fromMs<i.toMs;
  return left.flatMap(i=>{
    if(i.ambiguous!==false) return [];
    const matches=right.filter(j=>overlaps(i,j));
    if(matches.length!==1) return [];
    const j=matches[0];
    if(j.ambiguous!==false || j.action!==i.action || left.some(k=>k!==i && overlaps(k,j))) return [];
    return [{entranceId:i.id,checkoutId:j.id,overlap:pair.overlap}];
  });
}

/** Private side-by-side review, never a receipt, a person match or a count
 * of items carried out. Inputs come from validated local producers only. */
export function reviewVisitViews(day:VisitDay,b:VisitViews) {
  if(day.mode!=="compare") return {state:"off"} as const;
  const m=b.mapping;
  if(!sameScope(day.plan.scope,m.scope) || !matchesVisitFeed(day,b.entrance,"entrance") ||
     !matchesVisitFeed(day,b.checkout,"checkout")) return hold("view_mismatch");
  if(b.aligned!==true || b.entrance.complete!==true || b.checkout.complete!==true) return hold("unaligned_or_partial");
  const coverage=visitDayCoverage(day,b.video);
  if(!coverage.entrance.contains(b) || !coverage.checkout.contains(b) ||
     b.toMs-b.fromMs>3600000) return hold("unverified_interval");
  const a=zones(b.entrance), c=zones(b.checkout);
  if(!a || !c) return hold("profile_mismatch");
  const door=a.get(m.doorId);
  if(!door || !["entry","exit"].includes(door.zone_type)) return hold("invalid_door");
  const {version,profileId,zoneId,polygonHash}=m.counter;
  // resolveTemporalZone hashes the stable terminal zone ID with the physical
  // analysis polygon frozen for the clip. IDs need not be equal.
  const counter=c.get(m.analysisZoneId);
  if(version!==1 || !validId(zoneId) || profileId!==b.checkout.profile.profileId || counter?.zone_type!=="service" ||
     digest({profileId,zoneId,polygon:counter.polygon.map(p=>[p.x,p.y])})!==polygonHash) return hold("invalid_counter");
  for(const role of ["entrance","checkout"] as const) {
    const map=role==="entrance"?a:c;
    const linked=new Set<string>();
    for(const pair of m.pairs) {
      if(!["partial","same_fixture"].includes(pair.overlap) || linked.has(pair[role]) ||
         map.get(pair[role])?.zone_type!=="general") return hold("invalid_link");
      linked.add(pair[role]);
    }
    const excluded=[...map.values()].filter(z=>z.zone_type==="ignore" || linked.has(z.id));
    const seen=new Set<string>();
    for(const i of b[role].interactions) {
      const z=map.get(i.zoneId);
      if(!validId(i.id) || seen.has(i.id) || !Number.isSafeInteger(i.fromMs) || !Number.isSafeInteger(i.toMs) ||
         i.fromMs<b.fromMs || i.toMs>b.toMs || i.fromMs>=i.toMs || !["reach","remove","return"].includes(i.action) ||
         z?.zone_type!=="general" || !inside(i.contact,z) ||
         excluded.some(other=>other.id!==z.id && inside(i.contact,other))) return hold("invalid_contact");
      seen.add(i.id);
    }
  }
  return {state:"review_only",assessmentKey:m.scope.assessmentKey,doorZoneId:door.id,
    counterPeak:counterPeak(b,counter,[...c.values()].filter(z=>z.zone_type==="ignore")),
    candidates:m.pairs.flatMap(p=>pairsForReview(b.entrance.interactions,b.checkout.interactions,p))} as const;
}

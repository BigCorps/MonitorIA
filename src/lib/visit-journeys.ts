import { compareVisitDay, type DailySample } from "./visit-diagnostics";
import { sameScope } from "../pdv/visit-capabilities";
import { evaluateMarketJourneyContinuity } from "./dreams-market-journey-policy";
import { matchesVisitFeed, visitDayCoverage, type FeedReference, type VisitDay,
  type VisitInputs, type FiscalClosure } from "./visit-day";

type Chapter = Readonly<{
  id:string; started_at:string; ended_at:string; tags:readonly string[] | null;
  scene_complexity:unknown;
  // Only a checkpoint validated by the local bridge may carry this status.
  provenance:"local_verified"|"conventional"|"unknown";
}>;

export type VisitSession = Readonly<{
  id:string; fromMs:number; toMs:number; closed:boolean;
}>;
export type EntranceSession = VisitSession & Readonly<{
  probablePeople:number; expectedChapters:number; chapters:readonly Chapter[];
}>;
type Sessions<T> = FeedReference & Readonly<{rows:readonly T[]; complete:boolean}>;
type Batch = Readonly<{
  entrance:Sessions<EntranceSession>; checkout:Sessions<VisitSession>; video:VisitInputs;
}>;

// A session crossing midnight/activation is only an opaque blocker.
// Never inspect chapters outside the authorized window or turn a cropped
// session into a full visit. Carry its reference to the adjoining batch.
function scopedRows<T extends VisitSession>(rows:readonly T[], fromMs:number, toMs:number) {
  const ids=new Set<string>();
  return rows.map(s=>{
    if(typeof s.id!=="string" || !s.id.trim() || ids.has(s.id) ||
       !Number.isSafeInteger(s.fromMs) || !Number.isSafeInteger(s.toMs) ||
       s.fromMs>=s.toMs || s.toMs<=fromMs || s.fromMs>=toMs) throw Error("invalid_visit_session");
    ids.add(s.id);
    const boundary=s.fromMs<fromMs || s.toMs>toMs;
    return {row:s,boundary,id:s.id,closed:s.closed===true && !boundary,
      fromMs:Math.max(s.fromMs,fromMs),toMs:Math.min(s.toMs,toMs)};
  });
}

// Two sorted edge lists allow counting competing intervals without creating
// a cartesian product. At equal timestamps an exit precedes the next entry.
function overlapCount(rows:readonly Window[]) {
  const starts=rows.map(s=>s.fromMs).sort((a,b)=>a-b);
  const ends=rows.map(s=>s.toMs).sort((a,b)=>a-b);
  function before(edge:number[], time:number) {
    let lo=0, hi=edge.length;
    while(lo<hi) {
      const mid=Math.floor((lo+hi)/2);
      if(edge[mid]<time) lo=mid+1;
      else hi=mid;
    }
    return lo;
  }
  return (s:Window)=>before(starts,s.toMs)-before(ends,s.fromMs+1);
}

type Window = Pick<VisitSession,"fromMs"|"toMs"|"closed">;

// Only evaluates clock overlaps. The same statistics can be obtained
// before activation from aggregate timings, without clips or identities.
export function visitTiming(entrances:readonly Window[], checkouts:readonly Window[]) {
  for (const rows of [entrances,checkouts]) for (const r of rows) {
    if(!Number.isSafeInteger(r.fromMs) || !Number.isSafeInteger(r.toMs) ||
      r.fromMs<0 || r.fromMs>=r.toMs) throw Error("invalid_visit_timing");
  }
  const entranceCount=overlapCount(entrances), checkoutCount=overlapCount(checkouts);
  const contested=overlapCount(checkouts.filter(s=>s.closed!==true || entranceCount(s)>1));
  return entrances.map(s=>{
    const checkoutCandidates=checkoutCount(s);
    const competing=entranceCount(s)>1 || checkoutCandidates>1 || contested(s)>0;
    return {checkoutCandidates,competing};
  });
}

const stamp=(value:string)=>typeof value==="string" && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ? Date.parse(value) : NaN;

function assessAccess(s:EntranceSession, repeated:Set<string>) {
  if(s.closed!==true) return "open";
  if(!s.chapters.length || s.expectedChapters!==s.chapters.length) return "incomplete_chapters";
  for(const c of s.chapters) {
    const a=stamp(c.started_at), b=stamp(c.ended_at);
    if(!c.id?.trim() || repeated.has(c.id) || !(s.fromMs<=a && a<b && b<=s.toMs)) return "invalid_chapter";
    if(c.provenance!=="local_verified" || !Array.isArray(c.tags) || !c.tags.includes("market_local_evidence"))
      return "unverified_source";
  }
  if(s.probablePeople!==1) return "people_uncertain";
  for(const c of s.chapters) {
    // The existing same-event shortcut must also satisfy the person and
    // visibility checks used for a sequence of separate chapters.
    const v=c.scene_complexity as Record<string,unknown>|null;
    if(!v || typeof v.confidence!=="number" || !Number.isFinite(v.confidence) ||
      v.confidence<0.6 || v.confidence>1 || v.visiblePersonCount!==1 || v.identityAmbiguity!=="low" ||
      (v.occlusionLevel!=="none" && v.occlusionLevel!=="partial")) return "ambiguous_scene";
  }
  const proof=evaluateMarketJourneyContinuity(s.chapters,s.probablePeople,s.expectedChapters);
  if (!proof.window) return "unconfirmed_boundaries";
  if (proof.evidence.length!==s.chapters.length) return "extra_chapters";
  if (stamp(proof.window.from)!==s.fromMs || stamp(proof.window.to)!==s.toMs) return "boundary_mismatch";
  return proof.state;
}

/** Internal session triage only. No physical identity inferred across cameras.
 * The checkout may be bypassed for an app purchase. A temporal candidate
 * never changes a receipt or supplies a payment / nonpayment decision.
 */
export function indexVisitJourneys(day:VisitDay, batch:Batch) {
  if(day.mode!=="compare") return {state:"off"} as const;
  return indexed(day,batch,visitDayCoverage(day,batch.video));
}

function indexed(day:Extract<VisitDay,{mode:"compare"}>,batch:Batch,video:ReturnType<typeof visitDayCoverage>) {
  if(!matchesVisitFeed(day,batch.entrance,"entrance") || !matchesVisitFeed(day,batch.checkout,"checkout"))
    throw Error("visit_session_scope_mismatch");
  const {fromMs,toMs}=day.plan.window;
  const a=scopedRows(batch.entrance.rows,fromMs,toMs);
  const b=scopedRows(batch.checkout.rows,fromMs,toMs);
  const seen=new Set<string>(), repeated=new Set<string>();
  for (const session of a) if(!session.boundary) for (const c of session.row.chapters) {
    if(seen.has(c.id)) repeated.add(c.id);
    seen.add(c.id);
  }
  a.sort((u,v)=>u.fromMs-v.fromMs || u.id.localeCompare(v.id));
  const timing=visitTiming(a,b);
  const complete=batch.entrance.complete===true && batch.checkout.complete===true;
  const observations=a.map((s,i)=>{
    const access=s.boundary ? "crosses_boundary" : assessAccess(s.row,repeated);
    const {checkoutCandidates,competing}=timing[i];
    const supported=access==="same_event_roundtrip" || access==="possible_session_roundtrip";
    const state=!complete ? "incomplete_batch" : !supported ? "unconfirmed_access"
      : !video.entrance.contains(s) || !video.checkout.contains(s) ? "insufficient_video"
      : competing ? "ambiguous" : checkoutCandidates ? "time_only" : "no_checkout_observation";
    return {sessionId:s.id, access, checkoutCandidates, competing, state,
      individualAttribution:"unconfirmed" as const};
  });
  const structurallyComplete=complete && b.every(s=>s.closed) && observations.every(o=>
    !["open","crosses_boundary","incomplete_chapters","invalid_chapter","unverified_source","extra_chapters","boundary_mismatch"].includes(o.access));
  return {state:structurallyComplete && video.complete ? "closed" : "partial",
    boundaries:a.filter(s=>s.boundary).length+b.filter(s=>s.boundary).length,
    observations, assessmentKey:day.plan.scope.assessmentKey} as const;
}

export function compareClosedVisitDay(day:VisitDay, batch:Batch, fiscal:FiscalClosure,
  current:DailySample, candidate:DailySample) {
  if(day.mode!=="compare") return {state:"off"} as const;
  if(!sameScope(day.plan.scope,fiscal.scope) || fiscal.day.fromMs!==day.day.fromMs ||
    fiscal.day.toMs!==day.day.toMs) throw Error("visit_closure_mismatch");
  const video=visitDayCoverage(day,batch.video);
  const sessions=indexed(day,batch,video);
  const settled=fiscal.state==="settled" && fiscal.confirmedAtMs!==null &&
    Number.isSafeInteger(fiscal.confirmedAtMs) && fiscal.confirmedAtMs>=day.day.toMs &&
    fiscal.confirmedAtMs<=day.plan.checkedAtMs;
  const accounted=candidate.visits===sessions.observations.length;
  const comparison=compareVisitDay(day.plan,current,
    {...candidate,complete:candidate.complete===true && sessions.state==="closed" && accounted && settled});
  return {...comparison, accounted, fiscalSettled:settled, videoComplete:video.complete, sessionsState:sessions.state,
    beforeActivationMs:video.beforeActivationMs, remainingMs:video.remainingMs};
}

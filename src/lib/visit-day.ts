import { planVisitComparison, type VisitComparison, type VisitGrant } from "./visit-comparison";
import { sameScope, type Scope } from "../pdv/visit-capabilities";

type Range = Readonly<{fromMs:number; toMs:number}>;
type Role = "entrance" | "checkout";
const range = (v:Range) => Number.isSafeInteger(v.fromMs) && Number.isSafeInteger(v.toMs) &&
  v.fromMs > 0 && v.toMs <= 8.64e15 && v.fromMs < v.toMs;

// Day boundaries come from the provider (e.g. oniiDayWindow). Check both
// midnights in the configured zone instead of assuming a day is always 24h.
function wholeDay(day:Range, timeZone:string) {
  if (!range(day) || day.fromMs % 1000 || day.toMs % 1000 || !timeZone) return false;
  try {
    const fmt = new Intl.DateTimeFormat("en-GB", { timeZone, year:"numeric", month:"2-digit",
      day:"2-digit", hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23" });
    const midnight = (ms:number) => {
      const parts = Object.fromEntries(fmt.formatToParts(ms).map(x=>[x.type, x.value]));
      return parts.hour+parts.minute+parts.second==="000000"
        ? Date.UTC(+parts.year,+parts.month-1,+parts.day) : NaN;
    };
    return midnight(day.toMs) - midnight(day.fromMs) === 86400000;
  } catch { return false; }
}

export function planVisitDay(config:VisitComparison | undefined, grants:readonly VisitGrant[],
  day:Range, sourceRevision:string, nowMs:number) {
  if (config?.mode !== "compare") return {mode:"off", reason:"disabled"} as const;
  if (!wholeDay(day,config.timeZone)) return {mode:"off", reason:"invalid_local_day"} as const;
  // The commercial day always retains both original boundaries, even if
  // the parallel service can read only a suffix of that day.
  const plan = planVisitComparison(config, grants, {
    fromMs: Math.max(config.validFromMs, day.fromMs), toMs: Math.min(nowMs, day.toMs),
    subjectKey:"day/"+day.fromMs, sourceRevision,
  },nowMs);
  if (plan.mode === "off") return plan;
  const binding = (role:Role) => ({agentId:config[role].agentId, profileRevision:config[role].profileRevision});
  return {mode:"compare", plan, sourceRevision, day:{fromMs:day.fromMs,toMs:day.toMs}, closed:day.toMs<=nowMs,
    bindings:{entrance:binding("entrance"),checkout:binding("checkout")}} as const;
}
export type VisitDay = ReturnType<typeof planVisitDay>;
export type ActiveVisitDay = Extract<VisitDay,{mode:"compare"}>;

export type FeedReference = Readonly<{
  scope:Scope; role:Role; cameraId:string; agentId:string; profileRevision:string;
}>;
export function matchesVisitFeed(day:ActiveVisitDay, feed:FeedReference, role:Role) {
  return feed.role===role && sameScope(day.plan.scope,feed.scope) &&
    feed.cameraId===day.plan.cameras[role] && feed.agentId===day.bindings[role].agentId &&
    feed.profileRevision===day.bindings[role].profileRevision;
}

// Read only independently validated spans. A heartbeat, a file modification
// timestamp or a request for a clip never proves continuity.
export type VisitVideo = FeedReference & Readonly<{
  spans:readonly (Range & {verified:boolean; clockConsistent:boolean})[];
}>;
export type VisitInputs = Readonly<Record<Role,VisitVideo>>;

function covered(day:ActiveVisitDay, role:Role, feed:VisitVideo) {
  if (!matchesVisitFeed(day,feed,role)) throw Error("visit_feed_mismatch");
  const {fromMs,toMs}=day.plan.window;
  const spans:Range[]=[];
  for (const s of feed.spans) {
    if (!range(s) || s.fromMs<fromMs || s.toMs>toMs) throw Error("visit_span_outside_plan");
    if (s.verified===true && s.clockConsistent===true) spans.push({fromMs:s.fromMs,toMs:s.toMs});
  }
  const merged: {fromMs:number; toMs:number}[]=[];
  for (const s of spans.sort((a,b)=>a.fromMs-b.fromMs)) {
    const prev=merged.at(-1);
    if (prev && s.fromMs<=prev.toMs) prev.toMs=Math.max(prev.toMs,s.toMs);
    else merged.push(s);
  }
  const milliseconds=merged.reduce((sum,s)=>sum+s.toMs-s.fromMs,0);
  const contains=(w:Range)=>{
    if (!range(w)) return false;
    let lo=0, hi=merged.length;
    while(lo<hi) {
      const mid=Math.floor((lo+hi)/2);
      if (merged[mid].fromMs<=w.fromMs) lo=mid+1;
      else hi=mid;
    }
    return lo>0 && merged[lo-1].toMs>=w.toMs;
  };
  return {milliseconds,contains,complete:contains(day.day)};
}

export function visitDayCoverage(day:ActiveVisitDay, inputs:VisitInputs) {
  const entrance=covered(day,"entrance",inputs.entrance);
  const checkout=covered(day,"checkout",inputs.checkout);
  return {entrance,checkout, complete:day.closed && entrance.complete && checkout.complete,
    beforeActivationMs:day.plan.window.fromMs-day.day.fromMs,
    remainingMs:day.day.toMs-day.plan.window.toMs};
}

export type FiscalClosure = Readonly<{
  scope:Scope; day:Range; state:"waiting"|"incomplete"|"settled";
  // Confirmed by the existing import path, never a start time for video.
  confirmedAtMs:number | null;
}>;

export function settledVisitDay(day:ActiveVisitDay,fiscal:FiscalClosure) {
  if(!sameScope(day.plan.scope,fiscal.scope) || fiscal.day.fromMs!==day.day.fromMs ||
    fiscal.day.toMs!==day.day.toMs) throw Error("visit_closure_mismatch");
  return fiscal.state==="settled" && fiscal.confirmedAtMs!==null &&
    Number.isSafeInteger(fiscal.confirmedAtMs) && fiscal.confirmedAtMs>=day.day.toMs &&
    fiscal.confirmedAtMs<=day.plan.checkedAtMs;
}

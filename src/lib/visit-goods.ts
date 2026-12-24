import { matchesVisitFeed, type ActiveVisitDay, type FeedReference } from "./visit-day";
import type { EntranceSession } from "./visit-journeys";
import { sameScope, type Scope } from "../pdv/visit-capabilities";

type Sighting = Readonly<{
  // One qualified physical item in one local piece of evidence. Separate
  // items in the same frame must have distinct anchors.
  feed:FeedReference; anchorId:string; atMs:number; crossingVerified?:boolean;
}>;
type Movement = Readonly<{
  // A reviewed physical journey, not a detector track, event ID or SKU.
  unitKey:string; take:readonly Sighting[];
  end:"returned"|"at_exit"|"uncertain"; last:readonly Sighting[];
  // Independent of the receipt. A brand, colour or category is insufficient.
  product:null | Readonly<{sku:string; proof:"read_code"|"verified_catalog"|"category"}>;
}>;
export type GoodsReview = Readonly<{
  scope:Scope; sessionId:string;
  // Separate private authorization. Neither an ordinary camera grant nor a
  // review tag allows the general camera to count merchandise.
  inventoryAuthorized:boolean; beforeFiscalContext:boolean; complete:boolean;
  reviewId:string; movements:readonly Movement[];
  second:null | Readonly<{reviewId:string; blind:boolean; exitCount:number}>;
}>;

const key=(s:string)=>typeof s==="string" && !!s.trim() && s.trim()===s;
const hold=(reason:string)=>({state:"hold",reason} as const);

/** Consolidate reviewed trajectories before opening the fiscal snapshot.
 * Called only for a checked visit with both cameras covered. Multiple angles
 * corroborate one movement. An unmatched gesture never creates a unit. */
export function visitGoods(day:ActiveVisitDay,session:EntranceSession,r:GoodsReview) {
  if(!sameScope(day.plan.scope,r.scope) || session.id!==r.sessionId) return hold("review_scope");
  if(r.inventoryAuthorized!==true || r.beforeFiscalContext!==true) return hold("inventory_unavailable");
  if(r.complete!==true || !key(r.reviewId) || !r.movements.length) return hold("incomplete_inventory");
  const exits=session.chapters.filter(c=>c.provenance==="local_verified" &&
    (c.tags?.includes("market_access_exit_observed") || c.tags?.includes("market_access_roundtrip_observed")));
  if(exits.length!==1) return hold("unverified_exit");
  const from=Date.parse(exits[0].started_at), to=Date.parse(exits[0].ended_at);
  const anchors=new Set<string>(), units=new Set<string>(), bySku=new Map<string,number>();
  let exited=0,returned=0,uncertain=0,unidentified=0;
  function check(s:Sighting) {
    const f=s.feed, role=f.role;
    if((role!=="entrance" && role!=="checkout") || !matchesVisitFeed(day,f,role) ||
       !Number.isSafeInteger(s.atMs) || s.atMs<session.fromMs || s.atMs>=session.toMs ||
       !key(s.anchorId)) return false;
    const ref=JSON.stringify([f.cameraId,s.anchorId]);
    if(anchors.has(ref)) return false;
    anchors.add(ref);
    return true;
  }
  for(const u of r.movements) {
    if(!key(u.unitKey) || units.has(u.unitKey)) return hold("duplicate_unit");
    units.add(u.unitKey);
    if(!u.take.length || !u.take.every(check) || !u.last.every(check)) return hold("invalid_anchor");
    const taken=u.take.reduce((latest,s)=>Math.max(latest,s.atMs),0);
    if(u.last.some(s=>s.atMs<=taken)) return hold("invalid_sequence");
    if(u.end==="uncertain") { uncertain++; continue; }
    if(!u.last.length) return hold("missing_end");
    if(u.end==="returned") { returned++; continue; }
    if(u.end!=="at_exit" || !u.last.some(s=>s.feed.role==="entrance" &&
       s.crossingVerified===true && s.atMs>=from && s.atMs<to)) return hold("unverified_exit");
    exited++;
    const product=u.product;
    if(product && (product.proof==="read_code" || product.proof==="verified_catalog") && key(product.sku)) {
      bySku.set(product.sku,(bySku.get(product.sku)??0)+1);
    } else unidentified++;
  }
  const second=r.second;
  const corroborated=uncertain===0 && !!second && key(second.reviewId) && second.reviewId!==r.reviewId &&
    second.blind===true && second.exitCount===exited;
  return {state:"observed",minimum:exited,maximum:exited+uncertain,returned,unidentified,corroborated,
    bySku,anchors} as const;
}

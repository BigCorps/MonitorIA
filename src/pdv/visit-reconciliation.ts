import {createHash} from "node:crypto";
import {indexVisitJourneys} from "../lib/visit-journeys";
import {settledVisitDay, visitDayCoverage, type FiscalClosure, type VisitDay} from "../lib/visit-day";
import {visitGoods,type GoodsReview} from "../lib/visit-goods";
import type {OniiDailySnapshot,OniiTransaction} from "./onii-daily-snapshot";
import {oniiVisitFields,sameScope,visitCapabilities,resolveFields,type FieldReport,type Scope,type VisitContext} from "./visit-capabilities";

type VisitBatch=Parameters<typeof indexVisitJourneys>[1];
type Observed=Extract<ReturnType<typeof visitGoods>,{state:"observed"}>;
type RecordLine={transaction:OniiTransaction; report:FieldReport; at:number};

export type VisitSettlement=Readonly<{
  scope:Scope; closure:FiscalClosure; snapshot:OniiDailySnapshot;
  // Calibrated offsets for reported transaction times, not inferred settlement times.
  timing:null | Readonly<{earlyMs:number; lateMs:number}>;
  allChannelsSettled:boolean;
  // Only SKUs whose commercial unit has been confirmed as one physical unit.
  unitSkus:ReadonlySet<string>;
  // Separately reviewed linkage. Include all compatible attempts, even rejected
  // ones. A timestamp by itself, an empty list of visits or a phone is no link.
  links:readonly Readonly<{sessionId:string; alternativesResolved:boolean;
    basis:"isolated_visit"|"time_only"; transactionKeys:readonly string[]}>[];
}>;

export function oniiVisitRevision(snapshot:OniiDailySnapshot) {
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}

// Exact positive thousandths. Never convert a weighted or unknown commercial
// quantity to a count, even if two fractional lines happen to total an integer.
function paidBasket(rows:readonly RecordLine[],allowed:ReadonlySet<string>) {
  const items=new Map<string,bigint>();
  let total=0n;
  for(const {transaction:t} of rows) {
    if(t.status!=="Sucesso" || !t.items.length) return null;
    let sum=0n;
    for(const item of t.items) {
      if(!item.sku.trim() || !allowed.has(item.sku) || !/^[1-9]\d{0,13}$/.test(item.quantityMilli) ||
         !Number.isSafeInteger(item.occurrences) || item.occurrences<1) return null;
      const quantity=BigInt(item.quantityMilli);
      if(quantity%1000n) return null;
      const milli=quantity*BigInt(item.occurrences);
      items.set(item.sku,(items.get(item.sku)??0n)+milli/1000n);
      sum+=milli;
    }
    if(sum.toString()!==t.paidQuantityMilli || sum.toString()!==t.attemptedQuantityMilli) return null;
    total+=sum/1000n;
  }
  if(total>BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {items,total:Number(total)};
}

const hold=(reason:string)=>({state:"hold",reason} as const);
function compare(scope:Scope,g:Observed,rows:RecordLine[],allowed:ReadonlySet<string>) {
  const range={minimum:g.minimum,maximum:g.maximum,returned:g.returned};
  if(g.minimum!==g.maximum) return {...hold("uncertain_movement"),...range};
  if(!g.corroborated) return {...hold("independent_check"),...range};
  if(!g.minimum) return {...hold("no_goods_at_exit"),...range};
  const context:VisitContext={scope,link:rows.length?"isolated_visit":"none",alternativesResolved:true,
    relevantVideoComplete:true,clocksConsistent:true,fiscalCoverage:"complete",goodsAtExitObserved:true,
    independentCountsReady:true,quantitiesComparable:true};
  const review=(reason:string)=>({state:"review",reason,...range} as const);
  if(!rows.length) {
    // Onii day admission verified the export contract. This only says that
    // no transaction was found in this fully covered window.
    const fields={saleId:"confirmed",paymentStatus:"confirmed",transactionAt:"confirmed"} as const;
    const window:FieldReport={scope,kind:"window",declared:fields,observed:fields,
      candidateCount:0,allRevisionsSettled:true};
    return visitCapabilities(scope,window,context).reviewExitWithoutSale
      ? review("no_compatible_sale") : hold("incomplete_window");
  }
  const paid:RecordLine[]=[];
  for(const row of rows) {
    const r=row.report;
    if(r.kind!=="transaction" || r.outcome==="pending" || r.outcome==="unknown") return hold("payment_unsettled");
    if(r.outcome==="paid") paid.push(row);
    else if(!visitCapabilities(scope,r,context).reviewInterruptedPurchase) return hold("unresolved_attempt");
  }
  if(!paid.length) return review(rows.every(r=>r.transaction.status==="Cancelada")
    ? "cancelled_only" : "no_successful_attempt");
  const basket=paidBasket(paid,allowed);
  if(!basket || !paid.every(row=>visitCapabilities(scope,row.report,context).compareUnits))
    return hold("incomparable_units");
  const summary={...range,paidUnits:basket.total,paidReceipts:paid.length};
  if(g.minimum>basket.total)
    return {...review("more_units_observed"),...summary,excess:g.minimum-basket.total};
  if(g.minimum<basket.total) return {...hold("fewer_units_observed"),...summary};
  if(g.unidentified) return {...hold("equal_units_unknown_products"),...summary};
  for(const [sku,count] of g.bySku) if(basket.items.get(sku)!==BigInt(count))
    return {...review("different_products"),...summary};
  return {state:"compatible",...summary} as const;
}

function lowerBound(lines:readonly RecordLine[],at:number) {
  let lo=0,hi=lines.length;
  while(lo<hi) {
    const mid=(lo+hi)>>>1;
    if(lines[mid].at<at) lo=mid+1;
    else hi=mid;
  }
  return lo;
}

function unique<T extends {sessionId:string}>(rows:readonly T[],expected:ReadonlySet<string>) {
  const map=new Map<string,T>();
  for(const row of rows) {
    if(!expected.has(row.sessionId) || map.has(row.sessionId)) throw Error("invalid_review_session");
    map.set(row.sessionId,row);
  }
  return map;
}

/** Read-only and private. Original fiscal results and the legacy delivery
 * path are never mutated. All inputs are from authenticated internal sources. */
export type VisitAssociationCandidate=Readonly<{
  sessionId:string; sourceRevision:string; fromMs:number; toMs:number;
  kind:"linked_receipts"|"no_compatible_receipt"; transactionKeys:readonly string[];
  // A handoff for private independent signing, never evidence of payment or loss.
  individualAttribution:"unconfirmed"; publication:"pending_independent_authority";
}>;
export function reviewOniiVisits(day:VisitDay,batch:VisitBatch,reviews:readonly GoodsReview[],f:VisitSettlement,
  options?:Readonly<{includeAssociationCandidates:true}>) {
  if(day.mode!=="compare") return {state:"off"} as const;
  const {scope,window}=day.plan;
  if(!sameScope(scope,f.scope)) throw Error("visit_scope_mismatch");
  if(!day.closed || window.fromMs!==day.day.fromMs || window.toMs!==day.day.toMs ||
     !settledVisitDay(day,f.closure) || f.allChannelsSettled!==true) return hold("incomplete_day");
  const timing=f.timing;
  if(!timing || ![timing.earlyMs,timing.lateMs].every(n=>Number.isSafeInteger(n) && n>=0))
    return hold("unverified_timing");
  const indexed=indexVisitJourneys(day,batch);
  if(indexed.state==="off" || !batch.entrance.complete || !batch.checkout.complete)
    return hold("incomplete_evidence");
  // A gap elsewhere in the day prevents a full cost comparison. Only review
  // isolated visits whose entire matching neighborhood is independently covered.
  const partial=indexed.state==="partial"?visitDayCoverage(day,batch.video):null;
  const sessions=new Map(batch.entrance.rows.map(s=>[s.id,s]));
  const ids=new Set(sessions.keys()), inventory=unique(reviews,ids), links=unique(f.links,ids);
  const goods=new Map<string,ReturnType<typeof visitGoods>>(),owners=new Map<string,string>();
  const repeated=new Set<string>();
  for(const [id,r] of inventory) {
    const result=visitGoods(day,sessions.get(id)!,r);
    goods.set(id,result);
    if(result.state!=="observed") continue;
    const refs=[...result.anchors,"review:"+r.reviewId];
    if(r.second) refs.push("review:"+r.second.reviewId);
    for(const anchor of refs) {
      const prior=owners.get(anchor);
      if(prior!==undefined) { repeated.add(prior); repeated.add(id); }
      else owners.set(anchor,id);
    }
  }

  const snapshot=f.snapshot;
  if(day.sourceRevision!==oniiVisitRevision(snapshot)) return hold("source_revision_changed");
  const reports=oniiVisitFields(day.plan,snapshot.localDate,{scope:f.scope,snapshot});
  // Full civil day only. The canonical normalizer orders transactions by ID.
  if(reports.length!==snapshot.transactions.length) return hold("incomplete_fiscal_window");
  const lines=snapshot.transactions.map((t,i)=>({transaction:t,report:reports[i],at:Date.parse(t.sourceTransactionAt)}))
    .sort((a,b)=>a.at-b.at);
  // Count claims including unreviewed and ambiguous sessions before assigning
  // any receipt. Prefix sums avoid expanding the visit x receipt product.
  const delta=new Int32Array(lines.length+1);
  const windows=indexed.observations.map(o=>{
    const v=sessions.get(o.sessionId)!;
    const start=v.fromMs-timing.earlyMs, end=v.toMs+timing.lateMs;
    const lo=lowerBound(lines,start),hi=lowerBound(lines,end);
    delta[lo]++; delta[hi]--;
    // A candidate may also belong to a visitor just outside this civil day,
    // even if the current visit's own padded window is fully contained.
    const sharedEdge=lo<hi && (lines[lo].at<window.fromMs+timing.lateMs ||
      lines[hi-1].at>=window.toMs-timing.earlyMs);
    const neighborhood={fromMs:Math.max(window.fromMs,start-timing.lateMs),
      toMs:Math.min(window.toMs,end+timing.earlyMs)};
    const covered=!partial || (partial.entrance.contains(neighborhood) && partial.checkout.contains(neighborhood));
    return {o,lo,hi,covered,boundary:start<window.fromMs || end>window.toMs || sharedEdge};
  });
  let count=0;
  const contested=[0];
  for(let i=0;i<lines.length;i++){
    count+=delta[i];
    contested.push(contested[i]+Number(count>1));
  }
  const associationCandidates:VisitAssociationCandidate[]=[];
  const results=windows.map(({o,lo,hi,boundary,covered})=>{
    const sessionId=o.sessionId;
    const block=(reason:string)=>({sessionId,...hold(reason)});
    if(boundary) return block("adjacent_day_needed");
    if(!covered) return block("incomplete_evidence");
    if(o.state!=="time_only" && o.state!=="no_checkout_observation") return block(o.state);
    if(repeated.has(sessionId)) return block("shared_evidence");
    if(contested[hi]!==contested[lo]) return block("shared_transaction");
    const g=goods.get(sessionId);
    // A verified boundary and fiscal link can be handed to the independent
    // authority before the inventory is conclusive. The review outcome below
    // remains pending. Legacy callers still receive exactly the old result.
    const link=links.get(sessionId);
    const linked=link?.basis==="isolated_visit" && link.alternativesResolved===true;
    const keys=new Set(linked?link.transactionKeys:[]);
    const rows=lines.slice(lo,hi);
    const consistent=linked && keys.size===link.transactionKeys.length && rows.length===keys.size &&
       rows.every(r=>keys.has(r.transaction.identity));
    if(options?.includeAssociationCandidates===true && consistent &&
       rows.every(({report:r})=>{
        if(r.kind!=="transaction" || r.outcome==="pending" || r.outcome==="unknown")return false;
        const d=resolveFields(scope,r);
        return d.saleId==="confirmed" && d.paymentStatus==="confirmed" && d.transactionAt==="confirmed";
       })){
      const v=sessions.get(sessionId)!;
      associationCandidates.push({sessionId,sourceRevision:day.sourceRevision,fromMs:v.fromMs,toMs:v.toMs,
       kind:rows.length?"linked_receipts":"no_compatible_receipt",
       transactionKeys:[...keys].sort(),individualAttribution:"unconfirmed",publication:"pending_independent_authority"});
    }
    if(!g || g.state==="hold") return block(g?.reason??"no_review");
    if(!linked) return block("unresolved_link");
    if(!consistent) return block("changed_candidates");
    return {sessionId,...compare(scope,g,rows,f.unitSkus)};
  });
  return {state:"review_only",coverage:indexed.state,assessmentKey:scope.assessmentKey,
    individualAttribution:"unconfirmed",results,
    ...(options?.includeAssociationCandidates===true?{associationCandidates}:{})} as const;
}

// Fiscal context, not person identification. This pilot never converts a
// receipt in the same time interval into proof of an individual's payment.
export type MarketReceipt={key:string;openedAt?:string|null;receivedAt:string;hasPaymentRecord?:boolean;isReversed?:boolean;hasItemCancellation:boolean;registeredUnits:number;cancelledUnits:number};
export function marketFiscalContext<T extends MarketReceipt>(receipts:readonly T[],start:string,end:string,complete:boolean){
 const a=Date.parse(start),b=Date.parse(end);
 if(!Number.isFinite(a)||!Number.isFinite(b)||b<a)return {state:"unavailable" as const,receipts:[] as T[],paid:0,cancelledWithoutPayment:0};
 const nearby=receipts.filter(s=>{
  const received=Date.parse(s.receivedAt),opened=Date.parse(s.openedAt??s.receivedAt);
  return Number.isFinite(received)&&Number.isFinite(opened)&&opened<=b&&received>=a;
 });
 const paid=nearby.filter(s=>s.hasPaymentRecord===true&&!s.isReversed).length;
 const cancelledWithoutPayment=nearby.filter(s=>s.hasPaymentRecord===false&&(s.isReversed===true||s.hasItemCancellation&&s.registeredUnits<=s.cancelledUnits)).length;
 const state=!complete?"partial":paid>0?"payment_in_window":cancelledWithoutPayment>0?"cancelled_without_payment_in_window":nearby.length?"receipts_in_window":"no_receipt_in_window";
 return {state,receipts:nearby,paid,cancelledWithoutPayment};
}

// Coverage is the UNION of committed fiscal windows, not the latest heartbeat.
// Require time for delayed receipts to become available before interpreting zero.
export function hasMarketFiscalCoverage(windows:readonly {window_from:string;window_to:string}[],from:string,to:string,now=Date.now()){
 const a=Date.parse(from),b=Date.parse(to);
 if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a||now-b<5*60000)return false;
 let covered=a;
 for(const w of windows.map(w=>[Date.parse(w.window_from),Date.parse(w.window_to)]).filter(w=>Number.isFinite(w[0])&&Number.isFinite(w[1])&&w[1]>w[0]).sort((x,y)=>x[0]-y[0])){
  if(w[1]<=covered)continue;
  if(w[0]>covered)return false;
  covered=Math.max(covered,w[1]);if(covered>=b)return true;
 }
 return false;
}
export function marketAccessPeriod(evidence:readonly {started_at:string;ended_at:string;tags:readonly string[]|null}[],probablePeople:number){
 const ordered=[...evidence].sort((a,b)=>Date.parse(a.started_at)-Date.parse(b.started_at));
 const entry="market_access_entry_observed",exit="market_access_exit_observed",round="market_access_roundtrip_observed";
 if(ordered.some(e=>e.tags?.includes(round)))return "same_event_roundtrip" as const;
 // Across events these are only possible session links, never identity proof.
 if(probablePeople!==1)return "unconfirmed" as const;
 const entries=ordered.filter(e=>e.tags?.includes(entry)),exits=ordered.filter(e=>e.tags?.includes(exit));
 if(entries.length===1&&exits.length===1&&Date.parse(entries[0]!.ended_at)<=Date.parse(exits[0]!.started_at))return "possible_session_roundtrip" as const;
 return "unconfirmed" as const;
}

// Session-level evidence only. Local track IDs are scoped to a single event;
// never use them, appearance or biometrics to join people across clips.
type MarketJourneyChapter={
 id:string;started_at:string;ended_at:string;tags:readonly string[]|null;scene_complexity?:unknown;
};
type MarketJourneyState=ReturnType<typeof marketAccessPeriod>;
export function evaluateMarketJourneyContinuity<T extends MarketJourneyChapter>(
 evidence:readonly T[],probablePeople:number,expectedChapters:number,
){
 const unresolved=(reason:string)=>({state:"unconfirmed" as MarketJourneyState,reason,window:null,evidence:[] as T[]});
 if(!Number.isInteger(expectedChapters)||expectedChapters<1||evidence.length!==expectedChapters||
    new Set(evidence.map(e=>e.id)).size!==evidence.length)return unresolved("incomplete_chapters");
 if(evidence.some(e=>!Number.isFinite(Date.parse(e.started_at))||!Number.isFinite(Date.parse(e.ended_at))||Date.parse(e.ended_at)<Date.parse(e.started_at)))return unresolved("invalid_chronology");
 const ordered=[...evidence].sort((a,b)=>Date.parse(a.started_at)-Date.parse(b.started_at));
 const has=(e:T,tag:string)=>e.tags?.includes(tag)===true;
 const entryTag="market_access_entry_observed",exitTag="market_access_exit_observed",roundTag="market_access_roundtrip_observed";
 const round=ordered.filter(e=>has(e,roundTag));
 const entries=ordered.filter(e=>has(e,entryTag)),exits=ordered.filter(e=>has(e,exitTag));
 // More than one boundary pair may represent distinct visits. Do not merge them.
 if(round.length===1&&entries.every(e=>e.id===round[0]!.id)&&exits.every(e=>e.id===round[0]!.id)){
  const e=round[0]!;
  return {state:"same_event_roundtrip" as const,reason:"observed_in_one_event",window:{from:e.started_at,to:e.ended_at},evidence:[e]};
 }
 if(round.length||entries.length!==1||exits.length!==1)return unresolved("ambiguous_or_missing_access");
 if(probablePeople!==1)return unresolved("multiple_or_unknown_participants");
 const entry=entries[0]!,exit=exits[0]!;
 if(Date.parse(entry.ended_at)>Date.parse(exit.started_at))return unresolved("overlapping_boundaries");
 const sequence=ordered.filter(e=>Date.parse(e.ended_at)>=Date.parse(entry.started_at)&&Date.parse(e.started_at)<=Date.parse(exit.ended_at));
 let covered=Date.parse(entry.started_at);
 for(const chapter of sequence){
  // A gap is not evidence of continuous presence. Initial pilot limit,
  // deliberately conservative and subject to calibration with actual clips.
  if(Date.parse(chapter.started_at)-covered>90_000)return unresolved("observation_gap");
  covered=Math.max(covered,Date.parse(chapter.ended_at));
  const c=chapter.scene_complexity;
  if(!c||typeof c!=="object"||Array.isArray(c))return unresolved("missing_scene_evidence");
  const s=c as Record<string,unknown>;
  if(typeof s.confidence!=="number"||s.confidence<.6||s.visiblePersonCount!==1||
    s.identityAmbiguity!=="low"||!["none","partial"].includes(String(s.occlusionLevel)))return unresolved("ambiguous_scene");
 }
 return {state:"possible_session_roundtrip" as const,reason:"ordered_session_evidence_not_identity",window:{from:entry.started_at,to:exit.ended_at},evidence:sequence};
}

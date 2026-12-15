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

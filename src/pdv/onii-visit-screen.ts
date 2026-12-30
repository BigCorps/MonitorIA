import { oniiVisitOutcome } from "./visit-capabilities";
import {createHash} from "node:crypto";
import { oniiLocalDay, oniiDayWindow, validOniiDay } from "./onii-daily-archive";
import type { OniiDailyScope } from "./onii-daily-snapshot";
import type { OniiVisitFile } from "./onii-visit-file";
import type { ScreenBasket } from "../lib/visit-screen";

/** Keep item descriptions, customer data and payment details out of the visual queue. */
export function oniiScreenBaskets(file:OniiVisitFile): ScreenBasket[] {
  return file.snapshot.transactions.map(t=>{
    const at=Date.parse(t.sourceTransactionAt);
    if(!Number.isSafeInteger(at)||oniiLocalDay(at)!==file.snapshot.localDate||
       !file.channels.has(t.identity)) throw Error("report_scope");
    const outcome=oniiVisitOutcome(t.status);
    const state=outcome==="paid"||outcome==="pending"?outcome:
      ["cancelled","declined","expired"].includes(outcome)?"interrupted":"unknown";
    const lines=t.items.map(i=>({sku:i.sku,milli:BigInt(i.quantityMilli)*BigInt(i.occurrences)}));
    const total=lines.reduce((q,l)=>q+l.milli,0n).toString();
    if(total!==t.attemptedQuantityMilli || (state==="paid" && total!==t.paidQuantityMilli))
      throw Error("report_units");
    return {key:t.identity,at,channel:file.channels.get(t.identity)!,state,lines};
  });
}

type RolloverSelection=Readonly<{enabled:true;primaryDay:string;adjacentDay:string}>;
/** Validate selected dates before any local decoder is started. */
export function oniiRolloverWindow(selection:RolloverSelection,nowMs:number) {
  if(selection.enabled!==true||!Number.isSafeInteger(nowMs)||
    !validOniiDay(selection.primaryDay)||!validOniiDay(selection.adjacentDay))
    throw Error("invalid_rollover_selection");
  const first=selection.primaryDay<selection.adjacentDay?selection.primaryDay:selection.adjacentDay;
  const last=first===selection.primaryDay?selection.adjacentDay:selection.primaryDay;
  const a=oniiDayWindow(first),b=oniiDayWindow(last);
  if(a.end!==b.start||Date.parse(b.end)>nowMs)throw Error("invalid_rollover_days");
  return {first,last,from:Date.parse(a.start),to:Date.parse(b.end)};
}
export function outsideRolloverContext(window:Readonly<{from:number;to:number}>,at:number,span:number){
  return !Number.isSafeInteger(at)||!Number.isSafeInteger(span)||span<=0||
    at-span<window.from||at+span>=window.to;
}

/** Explicit private rollover replay. A date-free ERP identity may occur in
 * both reports, e.g. a corrected timestamp. Do not prefer one revision or
 * produce a partial count in that case. This is a read-only input guard,
 * not an authority or proof that either fiscal report is complete.
 */
export function oniiScreenCalendar(
  files:readonly OniiVisitFile[],
  scope:OniiDailyScope,
  selection:RolloverSelection,
  nowMs:number,
) {
  if(files.length!==2)throw Error("invalid_rollover_selection");
  const {first,last,from,to}=oniiRolloverWindow(selection,nowMs);
  const seenDays=new Set<string>(), seenSales=new Set<string>(), seenKeys=new Set<string>();
  const byDay=new Map<string,ReturnType<typeof oniiScreenBaskets>>();
  const summaries=new Map<string,{localDate:string;attempts:number;paid:number;paidCents:string;
    commercialMilli:string;counts:Record<"ecommerce"|"tef"|"unknown",number>}>();
  for(const f of files){
    const s=f.snapshot;
    if(s.version!==1||s.timestampKind!=="transaction_reported_gmt_minus_3"||
      s.organizationId!==scope.organizationId||s.moduleId!==scope.moduleId||
      s.branchCode!==scope.branchCode||s.terminalId!==scope.terminalId||
      (s.localDate!==first&&s.localDate!==last)||seenDays.has(s.localDate)||
      !s.transactions.length||s.transactions.length>10000||f.channels.size!==s.transactions.length)
      throw Error("rollover_scope_or_revision");
    seenDays.add(s.localDate);
    for(const t of s.transactions){
      if(typeof t.sourceSaleId!=="string"||!/^[a-f0-9]{24}$/i.test(t.sourceSaleId))
        throw Error("rollover_transaction_invalid");
      // Use the actual normalizer's date-free hash, plus the canonical hex ID
      // for collision detection without changing the official fiscal identity.
      const identity="onii:"+createHash("sha256").update(JSON.stringify(
        [scope.organizationId,scope.moduleId,scope.branchCode,scope.terminalId,t.sourceSaleId]),"utf8").digest("hex");
      const canonical=t.sourceSaleId.toLowerCase();
      if(t.identity!==identity||seenKeys.has(identity)||seenSales.has(canonical))
        throw Error("rollover_transaction_conflict");
      if(!["tef","ecommerce","unknown"].includes(f.channels.get(identity)??""))
        throw Error("rollover_channel_invalid");
      seenKeys.add(identity);seenSales.add(canonical);
    }
    const baskets=oniiScreenBaskets(f);
    const paid=baskets.filter(x=>x.state==="paid");
    const counts={ecommerce:0,tef:0,unknown:0};
    for(const x of paid)counts[x.channel]++;
    byDay.set(s.localDate,baskets);
    summaries.set(s.localDate,{localDate:s.localDate,attempts:baskets.length,paid:paid.length,
      counts,paidCents:String(s.transactions.reduce((n,t)=>n+BigInt(t.paidCents??0),0n)),
      commercialMilli:String(paid.reduce((n,t)=>n+t.lines.reduce((q,l)=>q+l.milli,0n),0n))});
  }
  if(seenDays.size!==2)throw Error("rollover_missing_day");
  return {baskets:[...byDay.get(first)!,...byDay.get(last)!],
    summaries:[summaries.get(first)!,summaries.get(last)!],
    window:{from,to},
    primaryDay:selection.primaryDay,adjacentDay:selection.adjacentDay};
}

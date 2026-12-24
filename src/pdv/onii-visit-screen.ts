import { oniiVisitOutcome } from "./visit-capabilities";
import { oniiLocalDay } from "./onii-daily-archive";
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

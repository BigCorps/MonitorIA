import {createHash} from "node:crypto";
import {webhookV1} from "./webhook-v1-contract";
import {validReceiptBinding} from "./shared-receipt-identity";

/** Pure supplier adapter. No database access, credential authority or queue side effects.
 * A caller must separately establish the exact active integration/store/terminal grant.
 * Keep source snapshots/revisions in the webhook ledger. Never ingest sandbox rows as sales. */
export const MINI_MARKETING_PROVIDER="mini_marketing";
export type MiniMarketingScope=Readonly<{storeId:string;terminalId:string}>;
function decimal3(n:number):bigint|null {
 // Shared receipt currently supports three decimals. Never round a six-decimal source.
 const s=n.toString(),m=/^(\d+)(?:\.(\d{1,3}))?$/.exec(s);
 if(!m)return null;
 return BigInt(m[1]!)*1000n+BigInt((m[2]??"").padEnd(3,"0"));
}
function fixed(n:bigint,places:number){
 const base=10n**BigInt(places);
 return (n/base).toString()+"."+(n%base).toString().padStart(places,"0");
}
export function normalizeMiniMarketingReceipt(input:unknown,scope:MiniMarketingScope){
 const parsed=webhookV1.safeParse(input);
 if(!parsed.success)return {kind:"held",reason:"invalid_contract"} as const;
 const e=parsed.data,s=e.sale;
 if(e.store_id!==scope.storeId||e.terminal_id!==scope.terminalId||
    !validReceiptBinding(MINI_MARKETING_PROVIDER,e.store_id,e.terminal_id))
  return {kind:"held",reason:"scope_mismatch"} as const;
 if(s.status!=="paid"&&s.status!=="cancelled")
  return {kind:"non_fiscal",status:s.status,sourceRevision:e.revision} as const;
 // A cancellation with no confirmed payment must not become a fiscal sale.
 const paid=s.payments.some(p=>p.paid_at!==null&&
  (p.status==="approved"||p.status==="refunded"||p.status==="partially_refunded"));
 if(!s.completed_at||!paid)return {kind:"held",reason:"payment_not_proven"} as const;
 if(s.total_quantity===null||s.items.length===0)
  return {kind:"held",reason:"quantity_not_proven"} as const;
 const declared=decimal3(s.total_quantity);
 let net=0n,cancelled=0n;
 for(const item of s.items){
  const gross=decimal3(item.quantity),removed=decimal3(item.cancelled_quantity);
  if(gross===null||removed===null)return {kind:"held",reason:"quantity_precision"} as const;
  net+=gross-removed;cancelled+=removed;
 }
 if(declared===null||declared!==net||net>99999999999999n||cancelled>99999999999999n)
  return {kind:"held",reason:"quantity_mismatch"} as const;
 const amount=BigInt(s.total_amount);
 if(amount>9999999999999n)return {kind:"held",reason:"amount_precision"} as const;
 // Common receipt key must be stable across revisions and avoid collisions between terminals.
 const saleId=createHash("sha256").update(JSON.stringify([e.store_id,e.terminal_id,s.id])).digest("hex");
 return {kind:"receipt",sourceRevision:e.revision,sourceSaleId:s.id,sourceEventId:e.event_id,
   receipt:{source:MINI_MARKETING_PROVIDER,branchCode:e.store_id,terminalId:e.terminal_id,saleId,
    openedAt:new Date(s.started_at).toISOString(),receivedAt:new Date(s.completed_at).toISOString(),
    hasPaymentRecord:true,isReversed:s.status==="cancelled",registeredUnits:fixed(net,3),
    cancelledUnits:fixed(cancelled,3),totalAmount:fixed(amount,2)},
   fiscalDetails:{status:s.status,cancelledAt:s.cancelled_at,totalQuantity:s.total_quantity,
    items:s.items,payments:s.payments.map(p=>({id:p.id,method:p.method,status:p.status,amount:p.amount,
      refunded_amount:p.refunded_amount,paid_at:p.paid_at}))}} as const;
}

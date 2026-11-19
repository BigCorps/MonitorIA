import type { PdvLegalSale } from "./contract";
import { saleSchema } from "./pilot-manifest";
/** Explicit inverse of the minimized TabletCloud storage projection. Never map a supplier DTO. */
export function storedSaleForConference(row:Record<string,unknown>,items:readonly Record<string,unknown>[]):PdvLegalSale {
  const text=(v:unknown)=>v==null?null:String(v);
  return saleSchema.parse({
    externalKey:[row.branch_code,row.terminal_id,row.sale_id].map(v=>encodeURIComponent(String(v))).join(":"),
    saleId:String(row.sale_id),branchId:String(row.branch_code),terminalId:String(row.terminal_id),pointOfSaleId:null,
    openedAt:text(row.opened_at),receivedAt:text(row.received_at),reversedAt:text(row.reversed_at),
    hasCancellation:row.has_item_cancellation===true,reversed:row.is_reversed===true,
    zeroTotalCandidate:row.total_amount===0,totalAmount:row.total_amount==null?null:Number(row.total_amount),
    cancelledAmount:row.cancelled_amount==null?null:Number(row.cancelled_amount),paymentRecorded:row.has_payment_record===true,
    registeredUnits:Number(row.registered_units),cancelledUnits:Number(row.cancelled_units),
    items:items.map(item=>({reference:text(item.sale_reference),productCode:text(item.product_code),productName:text(item.product_name),quantity:Number(item.quantity),
      cancelled:item.is_cancelled===true,movedAt:text(item.moved_at),cancelledAt:text(item.cancelled_at),cancellationReason:null})),
  });
}

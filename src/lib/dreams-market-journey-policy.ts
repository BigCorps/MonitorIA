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

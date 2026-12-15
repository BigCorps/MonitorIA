import test from "node:test";
import assert from "node:assert/strict";
import {marketFiscalContext,reconcileMarketJourneyFiscal} from "../src/lib/dreams-market-journey-policy";
const start="2026-12-15T12:00:00Z",end="2026-12-15T12:10:00Z";
const base={key:"sale",openedAt:start,receivedAt:end,hasPaymentRecord:false,hasItemCancellation:true,registeredUnits:1,cancelledUnits:1};
test("partial data cannot establish no receipt or payment",()=>{assert.equal(marketFiscalContext([],start,end,false).state,"partial");assert.equal(marketFiscalContext([base],start,end,false).state,"partial");});
test("cancelled item with paid remaining purchase is not cancellation without payment",()=>{const r=marketFiscalContext([{...base,hasPaymentRecord:true,registeredUnits:2}],start,end,true);assert.equal(r.paid,1);assert.equal(r.cancelledWithoutPayment,0);});
test("explicit unpaid full cancellation is separate from payment",()=>{const r=marketFiscalContext([base],start,end,true);assert.equal(r.state,"cancelled_without_payment_in_window");assert.equal(r.cancelledWithoutPayment,1);});
test("unknown payment is not no payment",()=>{const r=marketFiscalContext([{...base,hasPaymentRecord:undefined}],start,end,true);assert.equal(r.cancelledWithoutPayment,0);assert.equal(r.state,"receipts_in_window");});

const terminals=[{branchCode:"site",terminalId:"a",cameraId:"cam"},{branchCode:"site",terminalId:"b",cameraId:"cam"}];
const paid={...base,...terminals[0]!,isReversed:false,hasPaymentRecord:true,hasItemCancellation:false,cancelledUnits:0};
const inputs={bindings:terminals,start,end,coverageComplete:true,localJourneyEvidence:true};
test("two terminals: payment and cancellation coexist without assigning either to a visitor",()=>{
 const partial={...paid,key:"partial",registeredUnits:4,cancelledUnits:1,hasItemCancellation:true};
 const cancelled={...base,...terminals[1]!,isReversed:false,key:"cancel"};
 const reversed={...paid,...terminals[1]!,key:"reversed",isReversed:true};
 const r=reconcileMarketJourneyFiscal({...inputs,receipts:[paid,partial,cancelled,reversed]});
 assert.equal(r.complete,true);assert.equal(r.individualAttribution,"unconfirmed");
 assert.equal(r.totals.paid,1);assert.equal(r.totals.paid_with_partial_cancellation,1);
 assert.equal(r.totals.unpaid_full_cancellation,1);assert.equal(r.totals.reversed,1);
 assert.equal(r.terminals[1]!.counts.paid,0);
});
test("zero receipts requires both complete fiscal coverage and local journey evidence",()=>{
 assert.equal(reconcileMarketJourneyFiscal({...inputs,receipts:[]}).state,"no_receipt_in_window");
 for(const change of [{coverageComplete:false},{localJourneyEvidence:false},{bindings:[]}]){
  assert.equal(reconcileMarketJourneyFiscal({...inputs,...change,receipts:[]}).state,"incomplete");
 }
});
test("unknown payment, duplicates and foreign terminals do not fabricate a cancellation or payment",()=>{
 const unknown={...paid,hasPaymentRecord:undefined};
 const other={...paid,terminalId:"foreign",key:"other"};
 const r=reconcileMarketJourneyFiscal({...inputs,receipts:[unknown,other]});
 assert.equal(r.totals.unknown,1);assert.equal(r.totals.paid,0);assert.equal(r.matches.length,1);
 assert.equal(reconcileMarketJourneyFiscal({...inputs,receipts:[paid,paid]}).complete,false);
});
test("explicit unpaid without cancellation remains separate from full cancellation",()=>{
 const r=reconcileMarketJourneyFiscal({...inputs,receipts:[{...paid,hasPaymentRecord:false}]});
 assert.equal(r.totals.unpaid_other,1);assert.equal(r.totals.unpaid_full_cancellation,0);
});

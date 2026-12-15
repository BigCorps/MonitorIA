import test from "node:test";
import assert from "node:assert/strict";
import {marketFiscalContext} from "../src/lib/dreams-market-journey-policy";
const start="2026-12-15T12:00:00Z",end="2026-12-15T12:10:00Z";
const base={key:"sale",openedAt:start,receivedAt:end,hasPaymentRecord:false,hasItemCancellation:true,registeredUnits:1,cancelledUnits:1};
test("partial data cannot establish no receipt or payment",()=>{assert.equal(marketFiscalContext([],start,end,false).state,"partial");assert.equal(marketFiscalContext([base],start,end,false).state,"partial");});
test("cancelled item with paid remaining purchase is not cancellation without payment",()=>{const r=marketFiscalContext([{...base,hasPaymentRecord:true,registeredUnits:2}],start,end,true);assert.equal(r.paid,1);assert.equal(r.cancelledWithoutPayment,0);});
test("explicit unpaid full cancellation is separate from payment",()=>{const r=marketFiscalContext([base],start,end,true);assert.equal(r.state,"cancelled_without_payment_in_window");assert.equal(r.cancelledWithoutPayment,1);});
test("unknown payment is not no payment",()=>{const r=marketFiscalContext([{...base,hasPaymentRecord:undefined}],start,end,true);assert.equal(r.cancelledWithoutPayment,0);assert.equal(r.state,"receipts_in_window");});

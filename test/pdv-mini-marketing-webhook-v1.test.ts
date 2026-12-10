import test from "node:test";
import assert from "node:assert/strict";
import {normalizeMiniMarketingReceipt} from "../src/pdv/mini-marketing-webhook-v1";
import {projectModuleSale} from "../src/lib/pdv-module-sales";
import {planLocalPdvReceiptClips} from "../src/pdv/local-receipt-clip-plan";

const scope={storeId:"test-store",terminalId:"test-terminal"};
// Sanitized synthetic fixture mirrors the observed sandbox sequence, not a real sale.
const start="2026-12-09T14:31:00-03:00",paid="2026-12-09T14:31:36-03:00",end="2026-12-09T14:35:00-03:00";
const completed={schema_version:"1.0",event_id:"event-4",event:"sale.completed",occurred_at:end,
 revision:4,store_id:scope.storeId,terminal_id:scope.terminalId,
 sale:{id:"sale-1",started_at:start,completed_at:paid,cancelled_at:null,abandoned_at:null,
 status:"paid",currency:"BRL",total_amount:500,total_quantity:1,
 items:[{line_id:"1",product_id:"p1",barcode:null,name:"Produto de teste",unit:"UN",quantity:2,
 cancelled_quantity:1,unit_price:500,total_amount:500}],
 payments:[{id:"p1",method:"pix",status:"approved",amount:500,refunded_amount:0,paid_at:paid}]}};
test("paid snapshot maps net units, cents, original instant and preserves items",()=>{
 const result=normalizeMiniMarketingReceipt(completed,scope);
 assert.equal(result.kind,"receipt");
 if(result.kind!=="receipt")throw new Error("not receipt");
 assert.equal(result.receipt.registeredUnits,"1.000");
 assert.equal(result.receipt.cancelledUnits,"1.000");
 assert.equal(result.receipt.totalAmount,"5.00");
 assert.equal(result.receipt.receivedAt,"2026-12-09T17:31:36.000Z");
 assert.equal(result.sourceRevision,4);
 assert.equal(result.fiscalDetails.items[0]?.name,"Produto de teste");
});
test("cancelled/refunded revision preserves receipt identity and original completion",()=>{
 const original=normalizeMiniMarketingReceipt(completed,scope);
 const revised=normalizeMiniMarketingReceipt({...completed,event_id:"event-6",event:"payment.updated",revision:6,
 sale:{...completed.sale,status:"cancelled",cancelled_at:end,payments:[{...completed.sale.payments[0],status:"refunded",refunded_amount:500}]}},scope);
 assert.equal(revised.kind,"receipt");
 if(original.kind!=="receipt"||revised.kind!=="receipt")throw new Error("not receipt");
 assert.equal(revised.receipt.saleId,original.receipt.saleId);
 assert.equal(revised.receipt.receivedAt,original.receipt.receivedAt);
 assert.equal(revised.receipt.isReversed,true);
 assert.equal(revised.fiscalDetails.payments?.[0]?.refundedAmount,"5.00");
});
test("pending or abandoned sessions do not produce paid receipts",()=>{
 for(const status of ["open","pending_payment","abandoned"]){
  const result=normalizeMiniMarketingReceipt({...completed,event:"payment.updated",
   sale:{...completed.sale,status,completed_at:null,abandoned_at:status==="abandoned"?end:null,payments:[]}},scope);
  assert.equal(result.kind,"non_fiscal");
 }
});
test("terminal mismatch rejected and distinct authorized terminals have distinct identity",()=>{
 assert.deepEqual(normalizeMiniMarketingReceipt(completed,{...scope,terminalId:"other"}),{kind:"held",reason:"scope_mismatch"});
 const a=normalizeMiniMarketingReceipt(completed,scope);
 const b=normalizeMiniMarketingReceipt({...completed,terminal_id:"other"},{...scope,terminalId:"other"});
 if(a.kind!=="receipt"||b.kind!=="receipt")throw new Error("not receipt");
 assert.notEqual(a.receipt.saleId,b.receipt.saleId);
});
test("unknown or inconsistent quantities are not silently treated as zero",()=>{
 for(const total_quantity of [null,2]){
  assert.equal(normalizeMiniMarketingReceipt({...completed,sale:{...completed.sale,total_quantity}},scope).kind,"held");
 }
});
test("six decimal precision is not rounded to fit legacy receipt",()=>{
 const result=normalizeMiniMarketingReceipt({...completed,sale:{...completed.sale,total_quantity:1.000001,
 items:[{...completed.sale.items[0],quantity:2.000001}]}},scope);
 assert.deepEqual(result,{kind:"held",reason:"quantity_precision"});
});
test("unpaid cancellation is held, never a sale",()=>{
 const result=normalizeMiniMarketingReceipt({...completed,event:"sale.cancelled",sale:{...completed.sale,
 status:"cancelled",cancelled_at:end,completed_at:null,payments:[]}},scope);
 assert.deepEqual(result,{kind:"held",reason:"payment_not_proven"});
});

test("normalized webhook uses the existing receipt projection and clip planner",()=>{
 const normalized=normalizeMiniMarketingReceipt(completed,scope);
 if(normalized.kind!=="receipt")throw new Error("not receipt");
 const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
 const grant={organizationId:id(1),agentId:id(2),moduleId:id(3),provider:"mini_marketing",
  branchCode:scope.storeId,terminalId:scope.terminalId,cameraId:id(4),zoneId:id(5),
  captureStartedAt:"2026-12-09T17:00:00.000Z",captureEndsAt:"2026-12-09T18:00:00.000Z"};
 const module={id:grant.moduleId,provider:grant.provider,branch_code:grant.branchCode};
 const row={module_id:grant.moduleId,sale_id:normalized.receipt.saleId,terminal_id:grant.terminalId,
  revision:normalized.sourceRevision,receipt:{...normalized.receipt,fiscalDetails:normalized.fiscalDetails}};
 const bindings=[{module_id:grant.moduleId,terminal_id:grant.terminalId,camera_id:grant.cameraId,zone_id:grant.zoneId}];
 const sale=projectModuleSale(module,row,bindings);
 assert.equal(sale?.cameraId,grant.cameraId);
 assert.equal(sale?.registeredUnits,"1.000");
 assert.equal(sale?.fiscalDetails?.version,2);
 assert.equal(sale?.fiscalDetails?.items?.[0]?.discount,null);
 assert.equal(sale?.fiscalDetails?.payments?.[0]?.change,null);
 const planned=planLocalPdvReceiptClips([module,row,bindings],grant,Date.parse("2026-12-09T17:32:00Z"));
 assert.equal(planned.status,"planned");
 assert.equal(planned.parts[0]?.clipStartsAt,"2026-12-09T17:30:50.000Z");
 assert.equal(planned.parts[0]?.clipEndsAt,"2026-12-09T17:31:46.000Z");
 assert.equal(planLocalPdvReceiptClips([module,row,bindings],{...grant,zoneId:id(6)},Date.parse("2026-12-09T17:32:00Z")).status,"blocked");
 assert.equal(planLocalPdvReceiptClips([module,row,bindings],grant,Date.parse("2026-12-09T18:01:00Z")).status,"blocked");
});

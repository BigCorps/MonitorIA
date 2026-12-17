import test from "node:test";
import assert from "node:assert/strict";
import {pdvReceiptVisualEstimate,comparePdvSaleItems} from "../src/pdv-legal/sale-visual-comparison";
import {summarizePdvTemporalObservation} from "../src/pdv-legal/sale-evidence-presentation";
const p=(index:number,count:number|null)=>({part_index:index,part_count:2,status:"ready",analysis_probable_items:2,analysis_counter_visible_items:count,analysis_count_limited:true});
test("eight visible cans across two parts are eight, not sixteen; same estimate used for review",()=>{
 const e=pdvReceiptVisualEstimate([p(0,8),p(1,8)])!;
 assert.deepEqual(e,{possibleItems:8,simultaneousItems:8,limited:true});
 const base={possibleItems:e.possibleItems,simultaneousItems:e.simultaneousItems,limited:e.limited,videoReady:true,cancelledUnits:0,hasPaymentRecord:true};
 assert.equal(comparePdvSaleItems({...base,registeredUnits:8}).status,"no_clear_difference");
 assert.equal(comparePdvSaleItems({...base,registeredUnits:6}).status,"possible_difference");
 for (const sale of [{registeredUnits: 9}, {registeredUnits: 6, cancelledUnits: 2}]) {
  const review = comparePdvSaleItems({...base,...sale});
  assert.equal(review.possibleItems, 8, "the review must use the same non-additive estimate");
  assert.equal(review.fiscalUnits, sale.registeredUnits, "fiscal units already exclude cancelled items");
  assert.equal(review.status, "possible_difference");
  assert.equal(review.recommendVideo, true);
  assert.equal(review.partialEvidence, true);
 }
 assert.equal(pdvReceiptVisualEstimate([p(0,8)]),null);
 assert.equal(pdvReceiptVisualEstimate([p(0,8),p(0,8)]),null);
 assert.equal(pdvReceiptVisualEstimate([p(0,null),p(1,null)]),null);
});
test("personal object types are described without being merchandise",()=>{
 const result=summarizePdvTemporalObservation({version:1,sessionActivity:"checkout",tracks:[],uncertainties:[],excludedObjects:["phone","payment_card","keys"].map(kind=>({kind,evidenceId:"00000000-0000-4000-8000-000000000001",confidence:.95}))});
 assert.match(result!.description,/celular, cartão, chaves/);
 assert.ok(result!.description.length<=500);
});

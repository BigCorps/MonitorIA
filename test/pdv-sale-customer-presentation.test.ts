import test from "node:test";
import assert from "node:assert/strict";
import {saleCustomerPresentation} from "../src/pdv-legal/sale-customer-presentation";
const now=Date.parse("2026-12-12T12:00:00Z");
const sale={receivedAt:"2026-12-12T11:50:00Z",registeredUnits:2,cancelledUnits:0,hasPaymentRecord:true,isReversed:false};
const comparison={status:"no_clear_difference" as const,title:"",summary:"Quantidade compatível",possibleItems:2,fiscalUnits:2,recommendVideo:false};
const visual={status:"analyzed" as const,videoStatus:"ready" as const,comparison};
test("pending and incomplete media never publish a count",()=>{
 assert.equal(saleCustomerPresentation(sale,undefined,now).state,"processing");
 assert.equal(saleCustomerPresentation(sale,{...visual,status:"pending"},now).found,null);
 assert.equal(saleCustomerPresentation(sale,{...visual,videoStatus:"incomplete"},now).state,"unverified");
});
test("compatible and divergent use stored comparison without altering fiscal count",()=>{
 assert.deepEqual(saleCustomerPresentation(sale,visual,now),{state:"compatible",title:"Compatível",sold:2,found:2,summary:"Quantidade compatível"});
 const result=saleCustomerPresentation(sale,{...visual,comparison:{...comparison,status:"possible_difference",possibleItems:3}},now);
 assert.equal(result.state,"difference");assert.equal(result.found,3);assert.equal(result.sold,2);
});
test("diagnostic-only local reports never become final comparisons",()=>{
 const preview={status:"inconclusive" as const,first:1,second:3,description:"Internal",needsReview:true,luna:{first:2,second:2}};
 assert.equal(saleCustomerPresentation(sale,{...visual,localPreview:preview},now).state,"unverified");
 assert.equal(saleCustomerPresentation(sale,{...visual,localPreview:{...preview,status:"pending"}},now).state,"processing");
});
test("cancelled zero-unit fiscal operation is a review category, not a claim of loss",()=>{
 const cancelled={...sale,registeredUnits:0,cancelledUnits:1,hasPaymentRecord:false};
 const result=saleCustomerPresentation(cancelled,{...visual,comparison:undefined},now);
 assert.equal(result.state,"difference");assert.equal(result.sold,0);assert.equal(result.found,null);assert.match(result.summary,/não indica perda/);
 assert.equal(saleCustomerPresentation({...cancelled,cancelledUnits:0},{...visual,comparison:undefined},now).state,"unverified");
 assert.notEqual(saleCustomerPresentation({...cancelled,isReversed:true},visual,now).state,"difference");
});
test("old records lacking evidence are not left processing indefinitely",()=>{
 assert.equal(saleCustomerPresentation({...sale,receivedAt:"2026-12-10T12:00:00Z"},undefined,now).state,"unverified");
});

test("a persisted first count is not a final result while an independent review is running",()=>{
 const waiting=saleCustomerPresentation(sale,{...visual,reviewPending:true,comparison:{...comparison,status:"possible_difference",possibleItems:1}},now);
 assert.equal(waiting.title,"Processando");assert.equal(waiting.found,null);assert.equal(waiting.sold,2);
 assert.equal(saleCustomerPresentation(sale,{...visual,reviewPending:false},now).state,"compatible");
 assert.equal(saleCustomerPresentation(sale,{...visual,reviewPending:true,videoStatus:"incomplete"},now).state,"processing");
});

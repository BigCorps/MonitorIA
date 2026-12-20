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

import {receiptRecoveryScope,receiptRecoveryPending,receiptPartProcessing,receiptReviewPending} from "../src/pdv-legal/receipt-processing-state";
const camera="11111111-1111-4111-8111-111111111111",moduleId="22222222-2222-4222-8222-222222222222";
const env={MONITORIA_AGENT_PDV_PILOT_ENABLED:"true",PDV_SALE_CLIPS_ENABLED:"true",PDV_TEMPORAL_API_ENABLED:"true"};
const metadata={pdvCountingProfile:{enabled:true,mode:"continuous_passage_v1",cameraId:camera,moduleId,effectiveFrom:"2026-12-09T03:00:00Z"},pdvAdaptiveVideoSampling:{version:1,enabled:true,cameraId:camera,moduleId,effectiveFrom:"2026-12-10T13:46:18Z"}};
const scope=receiptRecoveryScope(metadata,env);
const part={status:"ready",analysis_state:"inconclusive",visual_submitted:false,content_sha256:"a".repeat(64),camera_id:camera,local_module_id:moduleId,requested_start_at:"2026-12-12T11:47:53Z",requested_end_at:"2026-12-12T11:50:00Z",actual_duration_seconds:"126.833",expires_at:"2026-12-19T11:50:00Z"};
test("ready MP4 without submission is processing while the existing recovery cron is eligible",()=>{
 assert.ok(scope);
 assert.equal(receiptRecoveryPending(part,scope,now),true);
 assert.equal(receiptPartProcessing(part,scope,now,true),true);
 assert.equal(saleCustomerPresentation(sale,{...visual,status:"inconclusive",reviewPending:receiptPartProcessing(part,scope,now,true)},now).title,"Processando");
 assert.equal(receiptRecoveryPending({...part,camera_id:"other"},scope,now),false);
 assert.equal(receiptRecoveryPending({...part,visual_submitted:true},scope,now),false);
 assert.equal(receiptRecoveryPending({...part,actual_duration_seconds:"0.5"},scope,now),false);
 assert.equal(receiptRecoveryPending({...part,requested_start_at:"2026-12-10T13:45:00Z",requested_end_at:"2026-12-10T13:47:00Z"},scope,now),false);
 assert.equal(receiptRecoveryPending(part,receiptRecoveryScope(metadata,{}),now),false);
 assert.equal(receiptRecoveryPending(part,scope,Date.parse(part.expires_at)),false);
 assert.equal(receiptPartProcessing({...part,status:"unavailable"},scope,now,true),false);
});
test("all active parts must finish; terminal partial coverage remains unverified",()=>{
 const active={...part,status:"retry"};
 assert.equal(receiptPartProcessing(active,scope,now,true),true);
 assert.equal(saleCustomerPresentation(sale,{...visual,videoStatus:"incomplete",reviewPending:true},now).title,"Processando");
 assert.equal(saleCustomerPresentation(sale,{...visual,videoStatus:"incomplete",reviewPending:false},now).title,"Não verificado");
});
test("only active or claimable independent reviews wait; finished failures and expired sessions are terminal",()=>{
 const p={...part,analysis_state:"analyzed",visual_submitted:true};
 const session={state:"done",expires_at:"2026-12-12T13:00:00Z"};
 const options={expected:true,readFailed:false,recent:true,now};
 const run={state:"running",hash:p.content_sha256,finished:null};
 assert.equal(receiptReviewPending(p,undefined,session,options),true);
 assert.equal(receiptReviewPending(p,run,session,options),true);
 for(const state of ["done","inconclusive","failed"])assert.equal(receiptReviewPending(p,{...run,state,finished:"2026-12-12T11:59:00Z"},session,options),false);
 assert.equal(receiptReviewPending(p,undefined,{...session,expires_at:"2026-12-12T11:59:00Z"},options),false);
 assert.equal(receiptReviewPending(p,undefined,session,{...options,expected:false}),false);
 assert.equal(receiptReviewPending(p,undefined,undefined,options),false);
 assert.equal(receiptReviewPending(p,undefined,undefined,{...options,readFailed:true}),true);
});
test("actual recovery can outlive the generic 24h display fallback without changing the final V4 verdict",()=>{
 const later=now+2*86400000;
 assert.equal(receiptPartProcessing(part,scope,later,false),true);
 assert.equal(saleCustomerPresentation(sale,{...visual,reviewPending:true},later).title,"Processando");
 assert.equal(saleCustomerPresentation(sale,undefined,later).title,"Não verificado");
 const preview={status:"inconclusive" as const,first:null,second:null,description:"Terminal",needsReview:true};
 assert.equal(saleCustomerPresentation(sale,{...visual,reviewPending:true,localPreview:preview},now).title,"Não verificado");
});

import {fiscalUnitsComparable,fiscalQuantityLabel} from "../src/pdv-legal/fiscal-quantity";
import {comparePdvSaleItems} from "../src/pdv-legal/sale-visual-comparison";
test("mixed physical measures remain separate even when fiscal aggregate is an integer",()=>{
 const item=(unit:string,quantity:string,lineId:string)=>({lineId,productCode:lineId,name:"Produto",unit,quantity,cancelledQuantity:"0.000",unitPrice:"1.0000",totalAmount:"1.00",discount:"0.00",recordedAt:null,cancelledAt:null});
 const fiscalDetails={version:1 as const,items:[item("UN","3.000","1"),item("M","2.500","2")]};
 assert.equal(fiscalUnitsComparable(fiscalDetails),false);
 assert.equal(fiscalQuantityLabel(fiscalDetails),"3 un. + 2,5 m");
 assert.equal(fiscalUnitsComparable({version:1,items:[item("M","2.000","1")]}),false);
 const mixed={...sale,registeredUnits:5.5,fiscalDetails};
 const result=comparePdvSaleItems({registeredUnits:5.5,cancelledUnits:0,possibleItems:4,limited:false,videoReady:true,comparableUnits:false});
 assert.equal(result.status,"inconclusive");assert.equal(result.fiscalUnits,null);
 assert.equal(saleCustomerPresentation(mixed,{...visual,comparison:result},now).state,"unverified");
 assert.equal(saleCustomerPresentation(mixed,{...visual,reviewPending:true},now).title,"Processando");
 assert.equal(fiscalUnitsComparable(undefined),true);
});

test("positive matching estimate is compatible even when limited; missing video and cancellations retain their guard",()=>{
 const args={registeredUnits:2,cancelledUnits:0,possibleItems:2,limited:true,videoReady:true,hasPaymentRecord:true};
 const result=comparePdvSaleItems(args);
 assert.equal(result.status,"no_clear_difference");assert.equal(result.partialEvidence,true);
 assert.equal(saleCustomerPresentation(sale,{...visual,comparison:result},now).state,"compatible");
 assert.equal(comparePdvSaleItems({...args,videoReady:false}).status,"inconclusive");
 assert.equal(comparePdvSaleItems({...args,cancelledUnits:1}).status,"inconclusive");
 assert.equal(comparePdvSaleItems({...args,possibleItems:0}).status,"inconclusive");
});

 test("an explicit scoped local queue stays processing beyond the generic 24-hour fallback",()=>{
 const preview={status:"pending" as const,first:null,second:null,description:"Queued",needsReview:false};
 assert.equal(saleCustomerPresentation(sale,{...visual,localPreview:preview},now+2*86400000).title,"Processando");
 assert.equal(saleCustomerPresentation(sale,{...visual,localPreview:{...preview,status:"inconclusive"}},now+2*86400000).title,"Não verificado");
});

test("a completed paid sale with full video and no conclusive quantity is estimate review, not unverified",()=>{
 const inconclusive={...visual,comparison:{...comparison,status:"inconclusive" as const,possibleItems:null}};
 const result=saleCustomerPresentation(sale,inconclusive,now);
 assert.equal(result.state,"review_estimate");assert.equal(result.title,"Revisar estimativa");assert.equal(result.found,null);
 assert.equal(saleCustomerPresentation(sale,{...inconclusive,reviewPending:true},now).state,"processing");
 assert.equal(saleCustomerPresentation(sale,{...inconclusive,videoStatus:"incomplete"},now).state,"unverified");
 const fiscal={registeredUnits:2,cancelledUnits:0,hasPaymentRecord:true,isReversed:false,revision:"a".repeat(64)};
 for(const found of [null,3]){
  const joint={status:"candidate" as const,multipart:true as const,first:null,second:null,description:"Fixture",needsReview:true,final:{state:"unverified" as const,found,summary:"Inconclusiva",fiscal,method:"insufficient_evidence" as const}};
  const result=saleCustomerPresentation(sale,{...visual,status:"pending",localPreview:joint},now);
  assert.equal(result.state,"review_estimate");assert.equal(result.found,found);
 }
});
test("ready Onii shared context never enters automatic count recovery or a false fiscal comparison",()=>{
 const contextual={...part,error_code:"onii_shared_window"};
 assert.equal(receiptRecoveryPending(contextual,scope,now),false);
 assert.equal(receiptPartProcessing(contextual,scope,now,true),false);
 assert.equal(receiptRecoveryPending({...part,error_code:"ordinary_retry"},scope,now),true);
 const p=saleCustomerPresentation(sale,{...visual,status:"inconclusive",comparison:{...comparison,status:"inconclusive",possibleItems:null,summary:"A gravação inclui transações próximas no mesmo caixa."}},now);
 assert.equal(p.state,"review_estimate");
 assert.equal(p.found,null);
 assert.match(p.summary,/transações próximas/);
});

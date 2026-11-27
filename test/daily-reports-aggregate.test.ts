import test from "node:test";
import assert from "node:assert/strict";
import { aggregateReportSales, aggregateReportEvents, previousReportDay, type ReportSale } from "../src/daily-reports/aggregate";
const day={date:"2026-11-25",timezone:"America/Sao_Paulo"};
const sale:ReportSale={branch:"A",terminal:"1",saleId:"s1",at:"2026-11-26T02:59:00Z",paid:true,reversed:false,itemCancellation:false,amountCents:300,analysis:"analyzed",possibleDifference:false};
test("local day boundary and previous day",()=>{
 assert.equal(previousReportDay("2026-11-26T02:59:00Z",day.timezone),"2026-11-24");
 assert.equal(previousReportDay("2026-11-26T03:00:00Z",day.timezone),"2026-11-25");
 const r=aggregateReportSales(day,[sale,{...sale,saleId:"s2",at:"2026-11-26T03:00:00Z"}],true);
 assert.equal(r.totals.records,1); assert.equal(r.hours[23]!.records,1);assert.equal(r.hours.length,24);
});
test("deduplicate by fiscal identity, not by sale id alone",()=>{
 const r=aggregateReportSales(day,[sale,sale,{...sale,branch:"B"},{...sale,terminal:"2"}],true);
 assert.equal(r.totals.records,3);assert.equal(r.branches.length,2);assert.equal(r.terminals.length,3);
 assert.equal(r.totals.revenueCents,900);
 assert.throws(()=>aggregateReportSales(day,[sale,{...sale,amountCents:301}],true));
});
test("analysis eligibility, pending, failed, unknown and late refresh",()=>{
 const r=aggregateReportSales(day,[sale,{...sale,saleId:"2",analysis:"pending"},{...sale,saleId:"3",analysis:"failed"},{...sale,saleId:"4",analysis:"not_eligible",reversed:true},{...sale,saleId:"5",analysis:"unknown"}],true);
 assert.equal(r.totals.eligible,4);assert.equal(r.totals.withoutAnalysis,3);assert.equal(r.totals.analysisCoverage,null);
 assert.equal(r.totals.completed,4);assert.equal(r.totals.reversed,1);
 const late=aggregateReportSales(day,[sale,{...sale,saleId:"2",analysis:"analyzed"}],true);
 assert.equal(late.totals.analysisCoverage,1);
 assert.equal(aggregateReportSales(day,[sale],false).totals.analysisCoverage,null);
 assert.equal(aggregateReportSales(day,[sale],false).totals.revenueCents,null);
 assert.equal(aggregateReportSales(day,[{...sale,amountCents:null}],true).totals.revenueCents,null);
});
test("coverage is not inferred from missing events",()=>{
 const coverage=Array.from({length:24},(_,i)=>i===0?"covered" as const:i===1?"uncovered" as const:"unknown" as const);
 const e={id:"e1",at:sale.at};
 const r=aggregateReportEvents(day,[e,e],coverage);
 assert.equal(r.totalEvents,1);assert.equal(r.hours[0]!.state,"no_recorded_activity");
 assert.equal(r.hours[1]!.state,"uncovered");assert.equal(r.hours[2]!.state,"insufficient_coverage");
 assert.equal(r.hours[23]!.state,"activity");
 assert.throws(()=>aggregateReportEvents({...day,date:"2026-02-30"},[],coverage));
});

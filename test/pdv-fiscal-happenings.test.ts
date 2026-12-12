import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {fiscalSaleEventDisplay} from "../src/pdv-legal/fiscal-event-display";
import {matchPdvSalesByTime} from "../src/pdv-legal/monitoring-match";
import {orderPdvMonitoringTimeline} from "../src/pdv-legal/monitoring-timeline";
import type {PdvMonitoringSale} from "../src/pdv-legal/monitoring-sales";

const sample:PdvMonitoringSale={
 key:"org:37766:8CFE728B0857:sale1",cameraId:"camera1",cameraName:"Caixa Ideal Life",
 branchCode:"37766",terminalId:"8CFE728B0857",zoneId:"zone1",
 cameraTerminalCount:2,openedAt:"2026-11-10T21:00:00Z",receivedAt:"2026-11-10T21:01:00Z",
 registeredUnits:3,cancelledUnits:1,totalAmount:75,hasItemCancellation:true,hasPaymentRecord:true,isReversed:false,
};
test("registered sale creates a distinct, traceable fiscal happening without inventing a visual match",()=>{
 assert.deepEqual(fiscalSaleEventDisplay(sample),{
  headline:"Venda registrada no PDV",
  status:"Pagamento registrado no PDV",
  summary:"Venda recebida da integração fiscal. Os movimentos da câmera ainda não comprovam quais itens foram apresentados ou entregues.",
  kind:"paid",
 });
 const ordered=orderPdvMonitoringTimeline([{id:"camera-event",cameraId:sample.cameraId,startedAt:"2026-11-10T21:00:30Z"}],[sample]);
 assert.deepEqual(ordered.map(x=>x.kind),["sale","event"]);
 assert.equal(ordered.filter(x=>x.kind==="sale").length,1);
});
test("reversal and missing payment are fiscal statuses, never camera assertions",()=>{
 assert.equal(fiscalSaleEventDisplay({...sample,isReversed:true}).kind,"reversed");
 assert.equal(fiscalSaleEventDisplay({...sample,hasPaymentRecord:false}).kind,"unpaid");
 assert.equal(fiscalSaleEventDisplay({...sample,hasPaymentRecord:undefined}).status,"Registro fiscal recebido");
});
test("shared-camera two-terminal checkout cannot be linked by time alone",()=>{
 const event={id:"movement",cameraId:sample.cameraId,startedAt:"2026-11-10T21:00:30Z",endedAt:"2026-11-10T21:00:45Z"};
 assert.deepEqual(matchPdvSalesByTime([event],[sample],true),[]);
 assert.deepEqual(matchPdvSalesByTime([event],[{...sample,cameraTerminalCount:1}],false),[]);
});
test("sale details resolve through authenticated, bounded, source-authorized server loader",async()=>{
 const page=await readFile(new URL("../app/dashboard/events/pdv-sale/page.tsx",import.meta.url),"utf8");
 const events=await readFile(new URL("../app/dashboard/events/event-list.tsx",import.meta.url),"utf8");
 const heading=await readFile(new URL("../app/dashboard/events/page.tsx",import.meta.url),"utf8");
 assert.match(page,/requireAuthenticatedUser\(/);
 assert.match(page,/getCurrentOrganization\(user\.id\)/);
 assert.match(page,/loadPdvMonitoringSales\(/);
 assert.match(page,/\.eq\("organization_id",org\.id\)/);
 assert.match(page,/\.eq\("terminal_id",sale\.terminalId\)/);
 assert.match(events,/data-source="pdv-legal"/);
 assert.match(events,/const awaitingSales=pdvSales/,"fiscal event survives any tentative camera time match");
 assert.match(heading,/<option value="pdv_sale">/);
});

test("zero-confidence unreviewed camera movements are not announced as verified facts",async()=>{
 const events=await readFile(new URL("../app/dashboard/events/event-list.tsx",import.meta.url),"utf8");
 assert.match(events,/event\.requiresReview && event\.confidence<=0 && !event\.humanVerdict/);
 assert.match(events,/Movimento visual inconclusivo/);
 assert.match(events,/Ocorrência não comprovada/);
});

test("monitoring totals are exact and independent of the capped fiscal cards",async()=>{
 const [loader,page]=await Promise.all([
  readFile(new URL("../src/pdv-legal/monitoring-sales.ts",import.meta.url),"utf8"),
  readFile(new URL("../app/dashboard/events/page.tsx",import.meta.url),"utf8"),
 ]);
 assert.ok(loader.includes('.select("sale_id",{count:"exact",head:true})'));
 assert.ok(loader.includes('.eq("organization_id",organizationId).eq("branch_code",camera.branchCode)'));
 assert.ok(loader.includes('.eq("terminal_id",camera.terminalId)'));
 assert.ok(loader.includes("totalSalesCount:requestedDayFrom"));
 assert.ok(loader.includes("selectedDaySalesCount:requestedDayFrom"));
 assert.ok(loader.includes("results.every(row=>"),"incomplete counts must not be published as exact totals");
 assert.ok(page.includes("countDayFromIso:chartHour?.from??dateOnlyToIso(toDate,timeZone)??undefined"),"day and hour filters count their selected window");
 assert.ok(page.includes('const pdvHeading=eventScopeOnly?"Acontecimentos de câmera":pdvCountKnown'),"only the fiscal stream uses the known fiscal count");
 assert.ok(page.includes("pdvTotal>pdv.sales.length"),"display limit is not the period total");
});

test("zero registered units and explicit cancellations are a cancelled receipt even with a payment flag",()=>{
 const cancelled=fiscalSaleEventDisplay({...sample,registeredUnits:0,cancelledUnits:1,hasPaymentRecord:true});
 assert.equal(cancelled.kind,"cancelled");
 assert.equal(cancelled.headline,"Venda Cancelada no PDV");
 assert.equal(fiscalSaleEventDisplay({...sample,registeredUnits:2,cancelledUnits:1}).kind,"paid");
 assert.equal(fiscalSaleEventDisplay({...sample,registeredUnits:0,cancelledUnits:0,hasPaymentRecord:false}).kind,"unpaid");
});

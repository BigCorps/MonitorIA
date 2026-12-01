import test from "node:test";
import assert from "node:assert/strict";
import {summarizePdvOperations,overlappingFiscalSales} from "../src/pdv-legal/operational-intelligence";
import type {PdvMonitoringSale} from "../src/pdv-legal/monitoring-sales";
function sale(key:string,overrides:Partial<PdvMonitoringSale>={}):PdvMonitoringSale{return {
 key,cameraId:"camera-1",cameraName:"Caixa",branchCode:"filial",terminalId:"A",openedAt:"2026-11-30T21:00:00Z",receivedAt:"2026-11-30T21:01:10Z",registeredUnits:2,cancelledUnits:0,totalAmount:10,hasItemCancellation:false,hasPaymentRecord:true,isReversed:false,...overrides};}
test("paid fiscal totals use local hour, deduplicate receipts, and exclude reversals and unpaid records",()=>{
 const a=sale("a"),b=sale("b",{terminalId:"B",totalAmount:20,registeredUnits:3,openedAt:"2026-11-30T21:00:50Z",receivedAt:"2026-11-30T21:02:20Z"});
 const result=summarizePdvOperations([a,a,b,sale("c",{isReversed:true}),sale("d",{hasPaymentRecord:false})],"America/Sao_Paulo",new Map([["a",{limited:true,visible:2}]]));
 assert.equal(result.sales,2);assert.equal(result.units,5);assert.equal(result.revenueCents,3000);assert.equal(result.ticketCents,1500);
 assert.equal(result.peak?.hour,18);assert.equal(result.medianSeconds,80);
 assert.deepEqual(result.quality,{limited:1,equal:1,higher:0,lower:0,unknown:1});
});
test("overlap marks both receipts, never same-terminal or different-camera receipts",()=>{
 const a=sale("a"),b=sale("b",{terminalId:"B",openedAt:"2026-11-30T21:00:30Z",receivedAt:"2026-11-30T21:03:00Z"});
 const c=sale("c",{cameraId:"other",terminalId:"C"}),d=sale("d",{terminalId:"D",openedAt:"2026-11-30T21:03:00Z",receivedAt:"2026-11-30T21:04:00Z"});
 assert.deepEqual([...overlappingFiscalSales([a,b,c,d])].sort(),["a","b"]);
 assert.equal(overlappingFiscalSales([a,sale("same")]).size,0);
});
test("missing visual count is unknown, not zero; empty day has no peak",()=>{
 const a=sale("a");
 assert.equal(summarizePdvOperations([a],"America/Sao_Paulo",new Map()).quality?.unknown,1);
 const empty=summarizePdvOperations([],"America/Sao_Paulo");assert.equal(empty.peak,null);assert.equal(empty.ticketCents,null);
});

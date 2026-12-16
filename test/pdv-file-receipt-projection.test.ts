import test from "node:test";
import assert from "node:assert/strict";
import {prepareAuthorizedCsvImport,type CsvImportContext} from "../src/pdv/csv-daily-ingestion";
import {projectStoredFileReceipt,type FileReceiptScope,type StoredFileReceipt} from "../src/pdv/file-receipt-projection";
import {planFileReceiptEvidence,type FileHistoricalEvidenceScope} from "../src/pdv/file-receipt-evidence-plan";
const id=(n:number)=>"10000000-0000-4000-8000-"+String(n).padStart(12,"0");
const scope={actorId:id(1),organizationId:id(2),moduleId:id(3)};
const bind={branchCode:"RUBI-TEST",terminalId:"1",cameraId:id(4),zoneId:id(5),siteId:id(6)};
const other={...bind,terminalId:"2",zoneId:id(7)};
const ctx:CsvImportContext={...scope,provider:"csv",enabled:true,paused:false,approved:true,moduleRevision:1,grants:[bind,other],
 profile:{...scope,version:1,revision:1,delimiter:";",encoding:"UTF-8",headerRow:1,headers:["id","terminal","time","quantity","total","status"],
 columns:{saleId:"id",terminal:"terminal",closedAt:"time",quantity:"quantity",total:"total",status:"status"},dateFormat:"iso-offset",decimalSeparator:".",
 granularity:"sale",quantitySemantics:"net",cancellationQuantity:"verified-no-item-cancellations",statuses:[{value:"accepted",state:"paid"},{value:"declined",state:"unpaid"},{value:"void",state:"void"}],
 bindings:[{branchCode:bind.branchCode,terminalId:"1",csvTerminal:"1"},{branchCode:bind.branchCode,terminalId:"2",csvTerminal:"2"}]}};
const authorized:FileReceiptScope={organizationId:scope.organizationId,moduleId:scope.moduleId,enabled:true,paused:false,approved:true,moduleRevision:1,profileRevision:1,grants:[bind,other]};
const when="2026-12-15T15:00:00.000Z";
const history=(binding:unknown)=>({organizationId:scope.organizationId,moduleId:scope.moduleId,moduleRevision:1,profileRevision:1,enabled:true,paused:false,approved:true,binding});
const rows=prepareAuthorizedCsvImport(new TextEncoder().encode("id;terminal;time;quantity;total;status\n"+
 ["A;1;"+when+";2;12.50;accepted","A;2;"+when+";3;20.00;accepted","B;1;"+when+";4;15.00;declined","C;1;"+when+";0;0.00;void"].join("\n")),scope,ctx).batch.receipts.map(p=>({
 organization_id:scope.organizationId,module_id:scope.moduleId,storage_id:p.storageId,branch_code:p.binding.branchCode,terminal_id:p.binding.terminalId,
 source_sale_id:p.sourceSaleId,state:p.candidate.state,source_closed_at:p.candidate.sourceClosedAt,profile_revision:1,module_revision:1,binding:p.binding,receipt:p.candidate.receipt,historical:history(p.binding)
} satisfies StoredFileReceipt));
const paid=()=>{const result=projectStoredFileReceipt(authorized,rows[0]);assert.ok(result?.kind==="fiscal_sale");return result;};
const span=(startsAt:string,endsAt:string)=>({startsAt,endsAt});
const now=Date.parse("2026-12-16T11:00:00Z");
const grant:FileHistoricalEvidenceScope={organizationId:scope.organizationId,moduleId:scope.moduleId,...bind,moduleRevision:1,profileRevision:1,profileId:id(8),monitoringAuthorized:true,
 bindingWindow:span("2026-12-15T00:00:00Z","2026-12-17T00:00:00Z"),captureWindow:span("2026-12-15T00:00:00Z","2026-12-17T00:00:00Z"),
 observedAt:"2026-12-16T10:59:50Z",validUntil:"2026-12-16T11:00:20Z",coverage:[span("2026-12-15T14:55:00Z","2026-12-15T15:05:00Z")]};

test("persisted file rows reuse the common fiscal projection without cross-terminal key collisions",()=>{
 const a=paid(),b=projectStoredFileReceipt(authorized,rows[1]);
 assert.ok(b?.kind==="fiscal_sale");assert.equal(a.sale.registeredUnits,"2.000");
 assert.equal(a.sale.totalAmount,"12.50");assert.equal(a.sale.receivedAt,when);
 assert.equal(a.ref.sourceSaleId,b.ref.sourceSaleId);assert.notEqual(a.sale.key,b.sale.key);
 assert.equal(a.sale.evidenceStatus,"not_verified");assert.equal(a.sale.revision,1);
});
test("unpaid and void stay separate from paid sales even with positive cart values",()=>{
 for(const r of rows.slice(2)){
  const x=projectStoredFileReceipt(authorized,r);
  assert.ok(x?.kind==="non_payment_review");assert.equal("sale" in x,false);
  assert.equal(planFileReceiptEvidence(x,grant,now).state,"review_only");
 }
});
test("rejects cross-tenant, stale revision, tampered identity, mismatched state or unauthorized binding",()=>{
 for(const r of [{...rows[0],organization_id:id(9)},{...rows[0],module_id:id(9)},{...rows[0],profile_revision:2},
  {...rows[0],storage_id:rows[1].storage_id},{...rows[0],state:"unpaid" as const},
  {...rows[0],source_closed_at:"2026-12-15T15:01:00Z"},{...rows[0],binding:other}])
  assert.equal(projectStoredFileReceipt(authorized,r),null);
 for(const s of [{...authorized,paused:true},{...authorized,approved:false},{...authorized,grants:[other]},
  {...authorized,grants:[bind,bind]},{...authorized,moduleRevision:0}])
  assert.equal(projectStoredFileReceipt(s,rows[0]),null);
});
test("historical fiscal admission survives harmless revisions but never widens current grants",()=>{
 const current={...authorized,moduleRevision:3,profileRevision:2};
 const accepted=projectStoredFileReceipt(current,rows[0]);assert.ok(accepted?.kind==="fiscal_sale");
 assert.equal(accepted.ref.moduleRevision,1);assert.equal(accepted.ref.profileRevision,1);
 assert.equal(accepted.evidenceStatus,"not_verified");assert.equal(accepted.sale.key,paid().sale.key);
 assert.equal(projectStoredFileReceipt(current,{...rows[0],historical:undefined}),null);
 assert.equal(projectStoredFileReceipt(authorized,{...rows[0],historical:undefined}),null);
 for(const historical of [null,{...history(bind),organizationId:id(9)},{...history(bind),moduleId:id(9)},
  {...history(bind),moduleRevision:3},{...history(bind),profileRevision:2},{...history(bind),approved:false},
  {...history(bind),paused:true},{...history(bind),enabled:false},history(other)])
  assert.equal(projectStoredFileReceipt(current,{...rows[0],historical}),null);
 assert.equal(projectStoredFileReceipt({...current,grants:[{...bind,zoneId:id(9)},other]},rows[0]),null);
 assert.equal(projectStoredFileReceipt({...current,paused:true},rows[0]),null);
 // Provenance does not allow using a current profile revision to claim old footage.
 assert.equal(planFileReceiptEvidence(accepted,{...grant,moduleRevision:3,profileRevision:2},now).state,"blocked");
});
test("uses the shared clip planner and admits yesterday only when actual continuous source coverage is verified",()=>{
 const p=paid();const r=planFileReceiptEvidence(p,grant,now);
 assert.ok(r.state==="candidate");assert.equal(r.parts.length,1);
 assert.equal(r.parts[0].clipStartsAt,"2026-12-15T14:57:50.000Z");assert.equal(r.parts[0].clipEndsAt,"2026-12-15T15:00:10.000Z");
 assert.equal(r.parts[0].estimatedStart,true);
 assert.deepEqual(planFileReceiptEvidence(p,{...grant,coverage:[span("2026-12-15T14:50:00Z","2026-12-15T14:59:00Z"),span("2026-12-15T14:59:00Z","2026-12-15T15:01:00Z")]},now),r);
 for(const coverage of [[],[span("2026-12-16T10:30:00Z","2026-12-16T10:59:50Z")],
  [span("2026-12-15T14:55:00Z","2026-12-15T14:59:00Z"),span("2026-12-15T14:59:01Z","2026-12-15T15:05:00Z")]])
  assert.equal(planFileReceiptEvidence(p,{...grant,coverage},now).state,"unavailable");
});
test("does not plan historical footage beyond the authorization, source freshness or matching binding",()=>{
 const p=paid();
 for(const g of [{...grant,organizationId:id(9)},{...grant,zoneId:id(9)},{...grant,monitoringAuthorized:false},
  {...grant,profileRevision:2},{...grant,validUntil:"2026-12-16T10:59:55Z"},
  {...grant,observedAt:"2026-12-16T10:58:00Z"}])assert.equal(planFileReceiptEvidence(p,g,now).state,"blocked");
 assert.equal(planFileReceiptEvidence(p,{...grant,captureWindow:span("2026-12-15T15:00:00Z","2026-12-17T00:00:00Z")},now).state,"unavailable");
});

import {loadFileReceiptProjectionPage} from "../src/pdv/file-receipt-read";
test("read boundary rejects unordered or cross-scope responses instead of dropping data",async()=>{
 const query={...scope,from:"2026-12-15T00:00:00Z",to:"2026-12-16T00:00:00Z",limit:2};
 const ordered=[...rows].sort((a,b)=>a.storage_id>b.storage_id?-1:1);
 let calls=0;
 const rpc=(data:unknown)=>async()=>{calls++;return {data,error:null};};
 const result=await loadFileReceiptProjectionPage(query,rpc({context:ctx,rows:ordered.slice(0,3)}));
 assert.ok(result?.nextCursor);
 assert.equal(result.sales.length+result.nonPaymentReview.length,2);
 assert.equal(result.nextCursor.storageId,ordered[1].storage_id);
 await assert.rejects(loadFileReceiptProjectionPage(query,rpc({context:{...ctx,organizationId:id(9)},rows:[]})),/invalid_file_projection_scope/);
 await assert.rejects(loadFileReceiptProjectionPage(query,rpc({context:ctx,rows:ordered.slice(0,2).reverse()})),/invalid_file_projection_order/);
 await assert.rejects(loadFileReceiptProjectionPage(query,rpc({context:ctx,rows:[{...ordered[0],organization_id:id(9)}]})),/invalid_file_projection_row/);
 await assert.rejects(loadFileReceiptProjectionPage(query,rpc({context:ctx,rows:[{...rows[0],historical:undefined}]})),/invalid_file_projection_row/);
 const olderPage=await loadFileReceiptProjectionPage(query,rpc({context:{...ctx,moduleRevision:2,profile:{...ctx.profile,revision:2}},rows:ordered.slice(0,2)}));
 assert.ok(olderPage);assert.equal(olderPage.sales.length+olderPage.nonPaymentReview.length,2);
 assert.equal(await loadFileReceiptProjectionPage(query,rpc(null)),null);
 const before=calls;
 await assert.rejects(loadFileReceiptProjectionPage({...query,limit:201},rpc(null)),/invalid_file_projection_limit/);
 assert.equal(calls,before);
});

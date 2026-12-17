import test from "node:test";
import assert from "node:assert/strict";
import {importAuthorizedDailyCsv,prepareAuthorizedCsvImport,type CsvImportContext,type CsvImportBatch,type CsvImportRepository} from "../src/pdv/csv-daily-ingestion";
const scope={actorId:"actor",organizationId:"10000000-0000-4000-8000-000000000001",moduleId:"20000000-0000-4000-8000-000000000001"};
const ctx:CsvImportContext={...scope,provider:"csv",enabled:true,paused:false,approved:true,moduleRevision:5,
 grants:[{branchCode:"A",terminalId:"1",cameraId:"cam1",zoneId:"zone1",siteId:"site"},{branchCode:"A",terminalId:"2",cameraId:"cam2",zoneId:"zone2",siteId:"site"}],
 profile:{version:1,revision:3,organizationId:scope.organizationId,moduleId:scope.moduleId,delimiter:";",encoding:"UTF-8",headerRow:1,
 headers:["id","time","qty","status","terminal"],columns:{saleId:"id",closedAt:"time",quantity:"qty",status:"status",terminal:"terminal"},
 dateFormat:"iso-offset",decimalSeparator:".",granularity:"sale",quantitySemantics:"net",cancellationQuantity:"verified-no-item-cancellations",
 statuses:[{value:"paid",state:"paid"},{value:"void",state:"void"}],bindings:[{branchCode:"A",terminalId:"1",csvTerminal:"1"},{branchCode:"A",terminalId:"2",csvTerminal:"2"}]}};
const first="0001;2026-12-16T10:00:00-03:00;2;paid;1";
const file=(...rows:string[])=>new TextEncoder().encode(["id;time;qty;status;terminal",...rows].join("\n"));
test("stable storage IDs are isolated by terminal, original fiscal number and profile preserved",()=>{
 const {batch}=prepareAuthorizedCsvImport(file(first,first.replace(/;1$/,";2")),scope,ctx);
 assert.equal(batch.receipts.length,2);assert.notEqual(batch.receipts[0].storageId,batch.receipts[1].storageId);
 assert.match(batch.receipts[0].storageId,/^csv:[a-f0-9]{64}$/);
 assert.equal(batch.receipts[0].sourceSaleId,"0001");
 assert.equal(batch.receipts[0].binding.cameraId,"cam1");assert.equal(batch.profileRevision,3);assert.equal(batch.moduleRevision,5);
 const newProfile={...ctx,profile:{...ctx.profile,revision:4}};
 assert.equal(prepareAuthorizedCsvImport(file(first),scope,newProfile).batch.receipts[0].storageId,batch.receipts[0].storageId);
});
test("scope, provider, pause, approval and every profile binding fail closed",()=>{
 for(const altered of [{...ctx,actorId:"another"},{...ctx,organizationId:"another"},{...ctx,moduleId:"another"},{...ctx,paused:true},{...ctx,enabled:false},{...ctx,approved:false},{...ctx,grants:[ctx.grants[0]]}]){
  assert.throws(()=>prepareAuthorizedCsvImport(file(first),scope,altered),/not_authorized/);
 }
});
test("non-payment explicitly separated from paid evidence",()=>{
 const {batch}=prepareAuthorizedCsvImport(file(first,first.replace("0001","0002").replace(";2;paid;",";0;void;")),scope,ctx);
 assert.equal(batch.receipts[0].evidence,"paid_receipt");
 assert.equal(batch.receipts[1].evidence,"non_payment_review");
 assert.equal(batch.receipts[1].candidate.receipt.receivedAt,null);
});
test("invalid receipt in report prevents any write, denied context never commits",async()=>{
 let calls=0;
 const repo:CsvImportRepository={loadAuthorizedContext:async()=>ctx,commitIfCurrent:async()=>{calls++;return {inserted:1,duplicates:0,conflicts:0,blocked:0}}};
 const res=await importAuthorizedDailyCsv(file(first,first.replace("0001","0002").replace("paid","unknown")),scope,repo);
 assert.equal(res.state,"review_required");assert.equal(res.inserted,0);assert.equal(calls,0);
 await assert.rejects(importAuthorizedDailyCsv(file(first),scope,{...repo,loadAuthorizedContext:async()=>null}),/not_authorized/);
 assert.equal(calls,0);
});
test("reports only committed counts; repository stale scope propagates; partial conflict is forbidden",async()=>{
 let received:CsvImportBatch|undefined;
 const repo:CsvImportRepository={loadAuthorizedContext:async()=>ctx,commitIfCurrent:async b=>{received=b;return {inserted:0,duplicates:1,conflicts:0,blocked:0}}};
 const res=await importAuthorizedDailyCsv(file(first),scope,repo);
 assert.equal(res.state,"committed");assert.equal(res.duplicates,1);assert.equal(res.inserted,0);
 assert.equal(received?.scope.actorId,scope.actorId);
 await assert.rejects(importAuthorizedDailyCsv(file(first),scope,{...repo,commitIfCurrent:async()=>{throw new Error("stale_scope")}}),/stale_scope/);
 await assert.rejects(importAuthorizedDailyCsv(file(first,first.replace(/;1$/,";2")),scope,{...repo,commitIfCurrent:async()=>({inserted:1,duplicates:0,conflicts:1,blocked:0})}),/invalid_csv_commit_result/);
 const conflict=await importAuthorizedDailyCsv(file(first),scope,{...repo,commitIfCurrent:async()=>({inserted:0,duplicates:0,conflicts:1,blocked:0})});
 assert.equal(conflict.state,"review_required");
 const atomic=await importAuthorizedDailyCsv(file(first,first.replace(/;1$/,";2")),scope,{...repo,commitIfCurrent:async()=>({inserted:0,duplicates:0,conflicts:1,blocked:1})});
 assert.equal(atomic.blocked,1);assert.equal(atomic.inserted,0);
});

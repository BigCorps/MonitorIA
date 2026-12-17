import test from "node:test";
import assert from "node:assert/strict";
import {createCsvRpcRepository} from "../src/pdv/csv-daily-rpc-repository";
import {importAuthorizedDailyCsv,type CsvImportContext} from "../src/pdv/csv-daily-ingestion";
const scope={actorId:"actor",organizationId:"10000000-0000-4000-8000-000000000001",moduleId:"20000000-0000-4000-8000-000000000001"};
const ctx:CsvImportContext={...scope,provider:"csv",enabled:true,paused:false,approved:true,moduleRevision:3,
 grants:[{branchCode:"A",terminalId:"1",cameraId:"cam",zoneId:"zone",siteId:"site"}],
 profile:{version:1,revision:2,organizationId:scope.organizationId,moduleId:scope.moduleId,delimiter:";",encoding:"UTF-8",headerRow:1,
 headers:["id","time","qty","status"],columns:{saleId:"id",closedAt:"time",quantity:"qty",status:"status"},dateFormat:"iso-offset",decimalSeparator:".",
 granularity:"sale",quantitySemantics:"net",cancellationQuantity:"verified-no-item-cancellations",
 statuses:[{value:"paid",state:"paid"},{value:"unpaid",state:"unpaid"}],bindings:[{branchCode:"A",terminalId:"1"}]}};
const file=new TextEncoder().encode("id;time;qty;status\n1;2026-12-16T11:00:00-03:00;2;paid\n2;2026-12-16T11:02:00-03:00;1;unpaid");
test("RPC receives only normalized receipts and server scope; unpaid timestamp is not invented",async()=>{
 const calls:{name:string;args:Record<string,unknown>}[]=[];
 const repo=createCsvRpcRepository(async(name,args)=>{calls.push({name,args});return {data:name==="sales_file_load_context"?ctx:{inserted:2,duplicates:0,conflicts:0,blocked:0},error:null};});
 const res=await importAuthorizedDailyCsv(file,scope,repo);assert.equal(res.inserted,2);assert.equal(calls.length,2);
 assert.deepEqual(calls[0].args,{p_actor:scope.actorId,p_org:scope.organizationId,p_module:scope.moduleId});
 const args=calls[1].args;assert.equal(args.p_profile_revision,2);assert.equal(args.p_module_revision,3);
 const receipts=args.p_receipts as {candidate:{receipt:{receivedAt:string|null}}}[];assert.equal(receipts[1].candidate.receipt.receivedAt,null);
 assert.equal(Object.hasOwn(args,"file"),false);
});
test("RPC errors, authorization mismatch and inconsistent counts fail closed",async()=>{
 for(const response of [{data:null,error:"private SQL error"},{data:{...ctx,organizationId:"other"},error:null}]){
  const repo=createCsvRpcRepository(async()=>response);await assert.rejects(importAuthorizedDailyCsv(file,scope,repo),/file_import/);
 }
 for(const data of [{inserted:2,duplicates:0,conflicts:1,blocked:0},{inserted:1,duplicates:0,conflicts:1,blocked:0},{inserted:-1,duplicates:3,conflicts:0,blocked:0}]){
  const repo=createCsvRpcRepository(async name=>({data:name==="sales_file_load_context"?ctx:data,error:null}));
  await assert.rejects(importAuthorizedDailyCsv(file,scope,repo),/invalid_file_commit_counts/);
 }
});

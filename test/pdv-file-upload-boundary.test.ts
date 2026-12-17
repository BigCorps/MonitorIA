import test from "node:test";
import assert from "node:assert/strict";
import {handleDailyFileUpload,fileUploadEnabled,type FileUploadActor} from "../src/pdv/file-upload-boundary";
import type {CsvImportContext,CsvImportRepository} from "../src/pdv/csv-daily-ingestion";
const id=(n:number)=>"10000000-0000-4000-8000-"+String(n).padStart(12,"0");
const actor:FileUploadActor={actorId:id(1),organizationId:id(2),role:"owner"},moduleId=id(3);
const scope={actorId:actor.actorId,organizationId:actor.organizationId,moduleId};
const ctx:CsvImportContext={...scope,provider:"csv",enabled:true,paused:false,approved:true,dailyUploadReady:true,moduleRevision:1,
 grants:[{branchCode:"A",terminalId:"1",cameraId:id(4),zoneId:id(5),siteId:id(6)}],
 profile:{version:1,revision:1,organizationId:scope.organizationId,moduleId,delimiter:";",encoding:"UTF-8",headerRow:1,headers:["id","time","qty","status"],columns:{saleId:"id",closedAt:"time",quantity:"qty",status:"status"},dateFormat:"iso-offset",decimalSeparator:".",granularity:"sale",quantitySemantics:"net",cancellationQuantity:"verified-no-item-cancellations",statuses:[{value:"paid",state:"paid"}],bindings:[{branchCode:"A",terminalId:"1"}]}};
const data="id;time;qty;status\n001;2026-12-16T10:00:00-03:00;1;paid";
const url="https://monitoria.example/api/integrations/sales-file-import";
async function request(opts:{filename?:string;data?:string;extra?:boolean;origin?:string;moduleId?:string;declared?:string}={}){
 const form=new FormData();form.append("moduleId",opts.moduleId??moduleId);
 form.append("file",new Blob([opts.data??data]),opts.filename??"sales.csv");
 if(opts.extra)form.append("organizationId",id(99));
 const prepared=new Request(url,{method:"POST",body:form});
 const body=await prepared.arrayBuffer();
 return new Request(url,{method:"POST",headers:{"origin":opts.origin??new URL(url).origin,
  "content-type":prepared.headers.get("content-type")!,"content-length":opts.declared??String(body.byteLength)},body});
}
function harness(override:Partial<CsvImportContext>={}){
 let loaded=0,commits=0,auth=0;
 const repo:CsvImportRepository={loadAuthorizedContext:async s=>{
  loaded++;assert.equal(s.actorId,actor.actorId);assert.equal(s.organizationId,actor.organizationId);
  return s.moduleId===moduleId?{...ctx,...override}:null;
 },commitIfCurrent:async batch=>{
  commits++;assert.deepEqual(batch.scope,scope);assert.equal(batch.receipts.length,1);
  return {inserted:commits===1?1:0,duplicates:commits===1?0:1,conflicts:0,blocked:0};
 }};
 return {deps:{enabled:true,authenticate:async()=>{auth++;return actor;},repository:()=>repo},
  counts:()=>({loaded,commits,auth})};
}
test("flag defaults off and disabled/cross-origin requests never authenticate or query",async()=>{
 for(const value of [undefined,"false","TRUE","1",""])assert.equal(fileUploadEnabled(value),false);
 assert.equal(fileUploadEnabled("true"),true);
 const h=harness();
 assert.equal((await handleDailyFileUpload(await request(),{...h.deps,enabled:false})).status,404);
 assert.equal((await handleDailyFileUpload(await request({origin:"https://other.example"}),h.deps)).status,403);
 assert.deepEqual(h.counts(),{loaded:0,commits:0,auth:0});
});
test("anonymous, viewer and tampered multipart scope fail without database calls",async()=>{
 const h=harness();
 assert.equal((await handleDailyFileUpload(await request(),{...h.deps,authenticate:async()=>null})).status,401);
 assert.equal((await handleDailyFileUpload(await request(),{...h.deps,authenticate:async()=>({...actor,role:"member"})})).status,403);
 assert.equal((await handleDailyFileUpload(await request({extra:true}),h.deps)).status,400);
 assert.equal(h.counts().loaded,0);
 assert.equal((await handleDailyFileUpload(await request({moduleId:id(99)}),h.deps)).status,403);
 assert.equal(h.counts().commits,0);
});
test("reject unauthorized, paused, not upload-ready and mismatched file format",async()=>{
 for(const override of [{dailyUploadReady:false},{dailyUploadReady:undefined},{enabled:false},{paused:true},{approved:false}]){
  const h=harness(override);
  assert.equal((await handleDailyFileUpload(await request(),h.deps)).status,403);
  assert.equal(h.counts().commits,0);
 }
 const h=harness();
 assert.equal((await handleDailyFileUpload(await request({filename:"test.xlsx"}),h.deps)).status,422);
 assert.equal(h.counts().commits,0);
});
test("body length is verified against actual bytes, including oversized and dishonest headers",async()=>{
 const h=harness();
 for(const [declared,status] of [["999999",413],["0",413],["10",400],["2000",400],["-1",413],["1e3",413]] as const){
  assert.equal((await handleDailyFileUpload(await request({declared}),h.deps)).status,status);
 }
 assert.equal((await handleDailyFileUpload(await request({data:"a".repeat(750001)}),h.deps)).status,400);
 assert.equal(h.counts().loaded,0);
});
test("result contains only counts, repeated uploads deduplicate, invalid report does not commit",async()=>{
 const h=harness();
 const first=await handleDailyFileUpload(await request(),h.deps);
 assert.equal(first.status,200);assert.match(first.headers.get("cache-control")??"",/no-store/);
 assert.deepEqual(await first.json(),{state:"committed",rows:1,rejected:0,inserted:1,duplicates:0,conflicts:0,blocked:0});
 assert.equal((await (await handleDailyFileUpload(await request(),h.deps)).json()).duplicates,1);
 const invalid=await handleDailyFileUpload(await request({data:data.replace(";paid",";unknown")}),h.deps);
 assert.equal((await invalid.json()).state,"review_required");assert.equal(h.counts().commits,2);
});

test("accepts a streamed multipart upload without Content-Length, with bounded body",async()=>{
 const h=harness(),r=await request(),body=await r.arrayBuffer();
 const header=new Headers(r.headers);header.delete("content-length");
 assert.equal((await handleDailyFileUpload(new Request(url,{method:"POST",headers:header,body}),h.deps)).status,200);
 assert.equal(h.counts().commits,1);
 const oversized=await request({data:"a".repeat(766001)}),header2=new Headers(oversized.headers);header2.delete("content-length");
 assert.equal((await handleDailyFileUpload(new Request(url,{method:"POST",headers:header2,body:await oversized.arrayBuffer()}),h.deps)).status,413);
 assert.equal(h.counts().commits,1);
});

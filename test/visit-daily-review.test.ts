import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createHash} from "node:crypto";
import {dailyVisitWorker,visitLedgerDigest,type VisitDayApproval} from "../src/pdv/visit-daily-review";
import {touchPayVisitSnapshot,linvixVisitSnapshot} from "../src/pdv/visit-report-adapters";

type Input=Parameters<ReturnType<typeof dailyVisitWorker>>[0];
const date="2026-10-22",start=Date.parse(date+"T00:00:00-03:00"),end=start+86400000,now=end+1000;
const entrance={cameraId:"wide",agentId:"agent",profileRevision:"front"};
const checkout={cameraId:"top",agentId:"agent",profileRevision:"counter"};
const payment=new Date(start+630000).toISOString();
const workbook=Buffer.from("synthetic workbook");
const digest=(b:Buffer)=>createHash("sha256").update(b).digest("hex");

function fixture(kind:"touchpay"|"linvix"="touchpay",siteId="store"){
 const scope={organizationId:"tenant",siteId};
 const source={moduleId:"module",provider:kind,branchCode:"branch",terminalId:"1",timeZone:"America/Sao_Paulo"};
 const validUntilMs=now+3600000;
 const base={...scope,source,bindingRevision:"cfg",validUntilMs,qualification:{approvedSalesOnly:true,completeLedger:true}};
 const config={...scope,...source,revision:"cfg",mode:"compare" as const,validFromMs:start,validUntilMs,entrance,checkout};
 const grant={...scope,bindingRevision:"cfg",authorized:true,allowedFromMs:start,allowedUntilMs:validUntilMs};
 const grants=[{...entrance,...grant,role:"entrance" as const,fiscal:null},{...checkout,...grant,role:"checkout" as const,fiscal:source}];
 const point={id:1,machineBoxId:siteId==="store"?12:13};
 const account={id:siteId+"-account",revision:"initial",siteId,point};
 const touch={...base,account},linvix={...base,terminalAndPaymentTimeVerified:true};
 const sale={uuid:"fe09b823-379d-48ec-abf4-6abcd0045678",pointOfSaleId:1,transactionAt:payment,paymentMethod:null,
   paymentAmountCents:123,totalPriceCents:null,items:[{productId:1,productDescription:null,quantity:1,priceCents:123,totalPriceCents:null}]};
 const audit={day:date,pointOfSaleId:1,totalCents:123,lineCount:1,unitCount:1,sales:[sale]};
 const excel={version:1 as const,localDate:date,lines:1,unitsMilli:1000,totalCents:123,
   sales:[{sourceSaleId:"001",paymentCompletionAt:payment,unitsMilli:1000,totalCents:123,
     fiscalDetails:{version:1 as const,items:[{lineId:"1",productCode:"1",name:"private",unit:"UN",quantity:"1.000",
       cancelledQuantity:"0.000",unitPrice:"1.2300",totalAmount:"1.23",discount:"0.00",recordedAt:null,cancelledAt:null}]}}]};
 // Independent control is fixed before the reader can supply or change any data.
 const approved=kind==="touchpay"?touchPayVisitSnapshot(touch,{connectionId:account.id,revision:account.revision,point,audit},now):
   linvixVisitSnapshot(linvix,excel,now);
 const approval:VisitDayApproval={config,grants,source:kind==="touchpay"?{kind,binding:touch}:
   {kind,binding:linvix,workbookSha256:digest(workbook)},
   close:{localDate:date,confirmedAtMs:end+500,revision:1,ledgerDigest:visitLedgerDigest(approved),allChannelsSettled:true}};
 const counts={reads:0,evidence:0,writes:0};
 const client={connectionId:account.id,revision:account.revision,listPointsOfSale:async()=>[point],
   async auditDay(id:number,day:string){assert.equal(id,point.id);assert.equal(day,date);return audit;}};
 const input:Input={
   authorize:async()=>approval,
   reader:kind==="touchpay"?{kind,async open(){counts.reads++;return client;}}:
    {kind,async readWorkbook(day){counts.reads++;assert.equal(day,date);return workbook;},
      parseLinvixDaily(file,day){assert.deepEqual(file,workbook);assert.equal(day,date);return excel;}},
   async evidence(day,keys) {
     counts.evidence++;
     assert.deepEqual(Object.keys(keys[0]).sort(),["atMs","identity"]);
     const scope=day.plan.scope,spans=[{...day.day,verified:true,clockConsistent:true}];
     const video={entrance:{...entrance,scope,role:"entrance" as const,spans},checkout:{...checkout,scope,role:"checkout" as const,spans}};
     const fromMs=start+600000,toMs=start+660000,sessionId="session";
     const visit={id:sessionId,fromMs,toMs,closed:true,probablePeople:1,expectedChapters:1,chapters:[{
       id:"chapter",started_at:new Date(fromMs).toISOString(),ended_at:new Date(toMs).toISOString(),
       tags:["market_local_evidence","market_access_roundtrip_observed"],provenance:"local_verified" as const,
       scene_complexity:{confidence:.95,visiblePersonCount:1,identityAmbiguity:"low",occlusionLevel:"none"}}]};
     return {batch:{video,entrance:{...video.entrance,complete:true,rows:[visit]},
       checkout:{...video.checkout,complete:true,rows:[]}},
       reviews:[{scope,sessionId,inventoryAuthorized:true,beforeFiscalContext:true,complete:true,reviewId:"first",
         second:{reviewId:"blind",blind:true,exitCount:2},movements:["a","b"].map(id=>({
           unitKey:id,end:"at_exit",product:{sku:"1",proof:"read_code"},
           take:[{feed:video.entrance,anchorId:"take"+id,atMs:fromMs+2000},{feed:video.checkout,anchorId:"verify"+id,atMs:fromMs+2100}],
           last:[{feed:video.entrance,anchorId:"exit"+id,atMs:toMs-500,crossingVerified:true}]}))}],
       settlement:{scope,closure:{scope,day:day.day,state:"settled",confirmedAtMs:end+500},
         timing:{earlyMs:0,lateMs:0},unitSkus:new Set(["1"]),allChannelsSettled:true,
         links:[{sessionId,alternativesResolved:true,basis:"isolated_visit",transactionKeys:[keys[0].identity]}]}};
   },
   async accept(key,review){
     counts.writes++;
     assert.match(key,/^[a-f0-9]{64}$/);
     assert.equal(review.individualAttribution,"unconfirmed");
     assert.doesNotMatch(JSON.stringify(review),/fe09b823|private|account|module|payment/);
     const row=review.results[0];
     assert.ok("excess" in row&&row.excess===1&&row.reason==="more_units_observed");
     return true;
   },
 };
 return {input,counts,approval,client,audit,excel,point};
}
test("scoped TouchPay and Linvix closures feed one private review each across restarts",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"review-"));
 const file=join(dir,"claims.db");
 let db=new DatabaseSync(file);
 try{
   const cases=[fixture(),fixture("touchpay","other"),fixture("linvix")];
   for(const f of cases)assert.equal((await dailyVisitWorker(db,()=>now)(f.input)).state,"reviewed");
   db.close();db=new DatabaseSync(file);
   for(const f of cases){
     assert.equal((await dailyVisitWorker(db,()=>now)(f.input)).state,"duplicate");
     assert.deepEqual(f.counts,{reads:1,evidence:1,writes:1});
   }
   assert.doesNotMatch(JSON.stringify(db.prepare("select * from private_visit_days_v1").all()),/session|tenant|private|account|module|payment/);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test("missing authorization, partial close, unverified payments and future dates stop before any external read",async()=>{
 const db=new DatabaseSync(":memory:"),run=dailyVisitWorker(db,()=>now);
 try{
   const {input,approval:a,counts}=fixture();
   for(const grant of [null,{...a,grants:a.grants.slice(1)},{...a,config:{...a.config,siteId:"foreign"}},
     {...a,close:{...a.close,allChannelsSettled:false}},{...a,close:{...a.close,confirmedAtMs:now+1}},
     {...a,close:{...a.close,localDate:"2026-10-23"}},{...a,close:{...a.close,ledgerDigest:""}}])
      assert.equal((await run({...input,authorize:async()=>grant})).state,"hold");
   assert.equal(a.source.kind,"touchpay");
   const src={...a.source,binding:{...a.source.binding,qualification:null}};
   assert.equal((await run({...input,authorize:async()=>({...a,source:src})})).state,"hold");
   assert.deepEqual(counts,{reads:0,evidence:0,writes:0});
 }finally{db.close();}
});

test("same totals with a different item, day, account, workbook, duplicate or late revocation cannot pass",async()=>{
 const db=new DatabaseSync(":memory:"),run=dailyVisitWorker(db,()=>now);
 try{
   for(const kind of ["account","day","sku","duplicate","identity","revoke","workbook","exception"]){
     const f=fixture(kind==="workbook"?"linvix":"touchpay",kind);
     if(kind==="account")f.client.revision="different";
     if(kind==="day")f.audit.day="2026-10-21";
     if(kind==="sku")f.audit.sales[0].items[0].productId=2;
     if(kind==="duplicate")f.audit.sales.push(f.audit.sales[0]);
     if(kind==="identity")f.client.listPointsOfSale=async()=>[{...f.point,machineBoxId:77}];
     if(kind==="workbook"&&f.input.reader.kind==="linvix")f.input.reader.readWorkbook=async()=>Buffer.from("another store");
     if(kind==="exception")f.client.auditDay=async()=>{throw Error("PRIVATE API response");};
     if(kind==="revoke"){let i=0;f.input.authorize=async()=>i++?null:f.approval;}
     const result=await run(f.input);
     assert.equal(result.state,"hold",kind);
     assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
     assert.equal(f.counts.evidence+f.counts.writes,0,kind);
   }
 }finally{db.close();}
});

test("single-flight, failed ACK, monotonic revisions and rejected stale owners",async()=>{
 const db=new DatabaseSync(":memory:");
 let t=now;
 const run=dailyVisitWorker(db,()=>t),f=fixture();
 try{
   const keys:string[]=[];
   const one={...f.input,accept:async(key:string)=>{keys.push(key);return false;}};
   const results=await Promise.all([run(one),run(one)]);
   assert.equal(results.filter(r=>"reason" in r&&r.reason==="busy_or_stale").length,1);
   assert.equal(f.counts.reads,1);
   const accept=async(key:string)=>{keys.push(key);return true;};
   assert.equal((await run({...f.input,accept})).state,"reviewed");
   assert.equal(keys[0],keys[1]);
   const corrected={...f.input,accept,authorize:async()=>({...f.approval,close:{...f.approval.close,revision:2}})};
   assert.equal((await run(corrected)).state,"reviewed");
   assert.notEqual(keys[1],keys[2]);
   assert.equal((await run(f.input)).state,"hold");
   const g=fixture("touchpay","lease");
   const result=await run({...g.input,evidence:async(day,candidates)=>{
     t+=120001;
     assert.equal((await run(g.input)).state,"reviewed");
     return g.input.evidence(day,candidates);
   }});
   assert.equal(result.state,"hold");
   assert.equal(g.counts.writes,1);
 }finally{db.close();}
});

test("a partial camera day or a changed fiscal close remains retryable without recording a conclusion",async()=>{
 const db=new DatabaseSync(":memory:"),run=dailyVisitWorker(db,()=>now);
 try{
   const f=fixture();
   const partial=await run({...f.input,evidence:async(day,keys)=>{
     const e=await f.input.evidence(day,keys);
     const video={...e.batch.video,checkout:{...e.batch.video.checkout,spans:[]}};
     return {...e,batch:{...e.batch,video}};
   }});
   assert.deepEqual(partial,{state:"hold",reason:"incomplete_review"});
   const changed=await run({...f.input,evidence:async(day,keys)=>{
     const e=await f.input.evidence(day,keys);
     return {...e,settlement:{...e.settlement,closure:{...e.settlement.closure,confirmedAtMs:end+1}}};
   }});
   assert.equal(changed.state,"hold");
   assert.equal(f.counts.writes,0);
   assert.equal((await run(f.input)).state,"reviewed");
 }finally{db.close();}
});

import {touchPayDayReader,linvixDayReader} from "../src/pdv/visit-day-readers";
test("real provider bindings hold on wrong account and reconcile one approved ledger only once", async()=>{
 const old=process.env.TOUCHPAY_API_ORIGIN;
 process.env.TOUCHPAY_API_ORIGIN="https://fixture.touchpay.market";
 const db=new DatabaseSync(":memory:");
 try {
   const run=dailyVisitWorker(db,()=>now);
   const {input,point,audit,counts}=fixture();
   const paths:string[]=[];
   const page=(items:unknown[])=>({items,pageSize:1000,pageIndex:1,totalItems:items.length,totalPages:1,
     hasPreviousPage:false,hasNextPage:false});
   const http:typeof fetch=async(url,init)=>{
     const uri=new URL(String(url));
     assert.equal(uri.origin,"https://fixture.touchpay.market");
     assert.equal(init?.method,"GET");
     assert.equal(init?.redirect,"error");
     paths.push(uri.pathname);
     if(uri.pathname.endsWith("/pointsOfSale"))return Response.json([point]);
     assert.equal(uri.searchParams.get("PointOfSaleId"),"1");
     assert.equal(uri.searchParams.get("Page"),"1");
     if(uri.pathname.endsWith("/transactions"))return Response.json(page([{
       uuid:audit.sales[0].uuid,pointOfSaleId:1,date:payment,paymentAmount:1.23,
       items:[{productId:1,quantity:1,price:1.23}]}]));
     return Response.json(page([{pointOfSaleId:1,totalPaymentAmount:1.23}]));
   };
   const reader=touchPayDayReader(async(connectionId,revision,siteId)=>({
     connectionId,revision,siteId,bearer:"SYNTHETIC_ONLY_KEY"}),http);
   const foreign=touchPayDayReader(async(connectionId,revision)=>({
     connectionId,revision,siteId:"other-store",bearer:"SYNTHETIC_ONLY_KEY"}),http);
   assert.equal((await run({...input,reader:foreign})).state,"hold");
   assert.equal(paths.length,0);
   assert.equal((await run({...input,reader})).state,"reviewed");
   assert.equal((await run({...input,reader})).state,"duplicate");
   assert.deepEqual(paths,["/api/public/pointsOfSale","/api/public/transactions","/api/public/transactions/totals"]);
   assert.equal(counts.writes,1);
   // Correct file hash does not authorize an invalid workbook.
   const file=fixture("linvix","xlsx-store");
   const xlsx=linvixDayReader(async(day,siteId)=>{
     assert.equal(day,date);assert.equal(siteId,"xlsx-store");return workbook;
   });
   assert.equal((await run({...file.input,reader:xlsx})).state,"hold");
   assert.equal(file.counts.writes,0);
 }finally{
   db.close();
   if(old===undefined)delete process.env.TOUCHPAY_API_ORIGIN;else process.env.TOUCHPAY_API_ORIGIN=old;
 }
});

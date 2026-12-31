import assert from "node:assert/strict";
import test from "node:test";
import {planVisitDay, type VisitInputs} from "../src/lib/visit-day";
import type {EntranceSession} from "../src/lib/visit-journeys";
import type {GoodsReview} from "../src/lib/visit-goods";
import {normalizeOniiDailyRows} from "../src/pdv/onii-daily-snapshot";
import {runPrivateVisitReview} from "../src/pdv/visit-private-review";
import {projectModuleSale} from "../src/lib/pdv-module-sales";
import {localMonitoringSale} from "../src/pdv/local-monitoring-sale";
import {rubiFiscalAnchor} from "../src/pdv-legal/rubi-panel-association";
import {touchPayVisitSnapshot,linvixVisitSnapshot,moduleVisitSnapshot} from "../src/pdv/visit-report-adapters";
import {oniiVisitRevision,reviewOniiVisits,type VisitSettlement,visitFiscalRevision,reviewFiscalVisits,type VisitFiscalSnapshot} from "../src/pdv/visit-reconciliation";

const headers=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Item","Cód. de Barras","Qtd",
  "Preço Un.","Total Item","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.",
  "Modalidade","Desconto (cashback)","Desconto (cupom)","Desconto Promoção"];
const fiscal={provider:"onii",moduleId:"00000000-0000-4000-8000-000000000002",branchCode:"A",terminalId:"1"};
const site={organizationId:"00000000-0000-4000-8000-000000000001",siteId:"shop"};
const start=Date.parse("2026-10-22T00:00:00-03:00"),end=start+86400000;
const grant={...site,bindingRevision:"cfg",authorized:true,allowedFromMs:start,allowedUntilMs:end+5000};
const entrance={cameraId:"wide",agentId:"w",profileRevision:"front"};
const checkout={cameraId:"top",agentId:"t",profileRevision:"counter"};
const scene={confidence:.95,visiblePersonCount:1,identityAmbiguity:"low",occlusionLevel:"none"};
function visit(id:string,a:number,b:number):EntranceSession {
  const fromMs=start+1000*a,toMs=start+1000*b;
  return {id,fromMs,toMs,closed:true,probablePeople:1,expectedChapters:1,chapters:[{
    id:"chapter-"+id,started_at:new Date(fromMs).toISOString(),ended_at:new Date(toMs).toISOString(),
    tags:["market_local_evidence","market_access_roundtrip_observed"],scene_complexity:scene,
    provenance:"local_verified"}]};
}
type Receipt={time?:string;status?:string;items?:[string,number][]};
const main=visit("one",600,660);
function fixture(receipts:Receipt[]=[{}],visits=[main]) {
  const rows=receipts.flatMap(({time="00:10:30",status="Sucesso",items=[["001",2]]},i)=>{
    const total=String(items.reduce((sum,[,q])=>sum+q*10,0));
    return items.map(([sku,q])=>["2026-10-22 "+time,(i+1).toString(16).padStart(24,"0"),status,
      "Store","Test product",sku,String(q),"10",String(q*10),total,total,"0",total,"pix","0","0","0"]);
  });
  const snapshot=normalizeOniiDailyRows([headers,...rows],{...site,...fiscal,headers,exportStore:"Store"});
  const period={fromMs:start,toMs:end};
  const d=planVisitDay({...site,...fiscal,mode:"compare",revision:"cfg",timeZone:"America/Sao_Paulo",
    validFromMs:start,validUntilMs:end+5000,entrance,checkout},[
    {...grant,...entrance,role:"entrance",fiscal:null},{...grant,...checkout,role:"checkout",fiscal},
  ],period,oniiVisitRevision(snapshot),end+2000);
  assert.equal(d.mode,"compare");
  const scope=d.plan.scope,spans=[{...period,verified:true,clockConsistent:true}];
  const video:VisitInputs={entrance:{...entrance,scope,role:"entrance",spans},checkout:{...checkout,scope,role:"checkout",spans}};
  const batch={video,entrance:{...video.entrance,complete:true,rows:visits},
    checkout:{...video.checkout,complete:true,rows:[]}};
  const f:VisitSettlement={scope,closure:{scope,state:"settled",confirmedAtMs:end+1000,day:period},
    timing:{earlyMs:0,lateMs:0},allChannelsSettled:true,snapshot,unitSkus:new Set(["001","002","1"]),
    links:visits.map(v=>({sessionId:v.id,alternativesResolved:true,basis:"isolated_visit",
      transactionKeys:snapshot.transactions.filter(t=>Date.parse(t.sourceTransactionAt)>=v.fromMs &&
        Date.parse(t.sourceTransactionAt)<v.toMs).map(t=>t.identity)}))};
  function review(skus=["001","001"],v=visits[0]):GoodsReview {
    return {scope,sessionId:v.id,inventoryAuthorized:true,beforeFiscalContext:true,complete:true,
      reviewId:v.id+"-first",second:{reviewId:v.id+"-blind",blind:true,exitCount:skus.length},
      movements:skus.map((sku,i)=>({unitKey:"unit"+i,end:"at_exit",product:{sku,proof:"read_code"},
        take:[{feed:video.entrance,anchorId:v.id+"-take-"+i,atMs:v.fromMs+2000},
          {feed:video.checkout,anchorId:v.id+"-other-"+i,atMs:v.fromMs+2100}],
        last:[{feed:video.entrance,anchorId:v.id+"-exit-"+i,atMs:v.toMs-500,crossingVerified:true}]}))};
  }
  function check(g:GoodsReview=review(),change:Partial<VisitSettlement>={}) {
    const r=reviewOniiVisits(d,batch,[g],{...f,...change});
    assert.equal(r.state,"review_only");
    const result=r.results[0];
    return {...result,reason:"reason" in result?result.reason:null};
  }
  return {day:d,batch,f,review,check};
}

test("two angles per unit, no checkout session and one complete payment can be compatible",()=>{
  const {check}=fixture();
  const r=check();
  assert.equal(r.state,"compatible");
  assert.ok("minimum" in r && r.minimum===2 && r.paidUnits===2);
  assert.doesNotMatch(JSON.stringify(r),/Test product|sku|001|anchor|cameraId|reviewId|onii:/);
});

test("two paid units of a different SKU require review even when totals coincide",()=>{
  const {check,review}=fixture();
  assert.equal(check(review(["001","002"])).reason,"different_products");
  assert.equal(check(review(["1","001"])).reason,"different_products");
  assert.equal(check(review(["001","001","002"])).reason,"more_units_observed");
  assert.equal(check(review(["001"])).reason,"fewer_units_observed");
  const g=review();
  for(const product of [null,{sku:"001",proof:"category" as const}])
    assert.equal(check({...g,movements:g.movements.map(u=>({...u,product}))}).reason,"equal_units_unknown_products");
});

test("a verified return reduces the basket, uncertainty retains a range",()=>{
  const {check,review}=fixture();
  const g=review(["001","001","002"]),[a,b,c]=g.movements;
  const back={...c,end:"returned" as const,last:[{...c.last[0],crossingVerified:false}]};
  assert.equal(check({...g,movements:[a,b,back],second:{...g.second!,exitCount:2}}).state,"compatible");
  const pending=check({...g,movements:[a,b,{...back,end:"uncertain"}]});
  assert.equal(pending.reason,"uncertain_movement");
  assert.ok("minimum" in pending && pending.minimum===2 && pending.maximum===3);
});

test("no autonomous inventory from an ordinary grant, reused review, unclear sequence or counter alone",()=>{
  const {review,check}=fixture(),g=review(),[u,v]=g.movements;
  for(const change of [{inventoryAuthorized:false},{beforeFiscalContext:false},{complete:false},{second:null},
    {second:{...g.second!,blind:false}},{second:{...g.second!,exitCount:3}},{second:{...g.second!,reviewId:g.reviewId}},
    {movements:[u,u]},{movements:[u,{...v,take:u.take}]},{movements:[u,{...v,last:[]}]},
    {movements:[u,{...v,last:[{...v.last[0],atMs:v.take[0].atMs}]}]},
    {movements:[u,{...v,last:[{...v.last[0],crossingVerified:false}]}]},
    {movements:[u,{...v,last:[{...v.last[0],feed:v.take[1].feed}]}]},
    {movements:[u,{...v,last:[{...v.last[0],feed:{...v.last[0].feed,profileRevision:"old"}}]}]}])
    assert.equal(check({...g,...change}).state,"hold");
});

test("an isolated visit includes all successful payments and ignores attempts resolved by them",()=>{
  const {check,review,f}=fixture([{status:"Recusada"},{items:[["001",1]]},{items:[["002",1]]}]);
  const g=review(["002","001"]);
  assert.equal(check(g).state,"compatible");
  const link=f.links[0];
  for(const edit of [{basis:"time_only" as const},{alternativesResolved:false},
    {transactionKeys:link.transactionKeys.slice(1)},{transactionKeys:[...link.transactionKeys,link.transactionKeys[0]]}])
    assert.equal(check(g,{links:[{...link,...edit}]}).state,"hold");
});

test("review absent and unsuccessful payments only on complete settled windows",()=>{
  for(const status of ["Recusada","expired","Cancelada"])
    assert.equal(fixture([{status}]).check().reason,status==="Cancelada"?"cancelled_only":"no_successful_attempt");
  for(const status of ["Pendente","other"])
    assert.equal(fixture([{status},{}]).check().reason,"payment_unsettled");
  const {day,batch,check,f,review}=fixture([{time:"00:11:00"}]);
  assert.equal(check().reason,"no_compatible_sale");
  for(const change of [{allChannelsSettled:false},{timing:null},{closure:{...f.closure,state:"waiting" as const}},
    {closure:{...f.closure,confirmedAtMs:end+3000}},{snapshot:{...f.snapshot,transactions:[]}}])
    assert.equal(reviewOniiVisits(day,batch,[review()],{...f,...change}).state,"hold");
});

test("canonical repeated rows count twice, two fractional rows never become a discrete item",()=>{
  const both=fixture([{items:[["001",1],["001",1]]}]);
  assert.equal(both.f.snapshot.transactions[0].items[0].occurrences,2);
  assert.equal(both.check().state,"compatible");
  assert.equal(both.check(undefined,{unitSkus:new Set()}).reason,"incomparable_units");
  const half=fixture([{items:[["001",.5],["001",.5]]}]);
  assert.equal(half.check(half.review(["001"])).reason,"incomparable_units");
});

test("unreviewed neighbors also reserve the same candidate in overlapping clock windows",()=>{
  const {day,batch,f,review}=fixture([{time:"00:11:02"}],[main,visit("next",665,750)]);
  const r=reviewOniiVisits(day,batch,[review()],{...f,timing:{earlyMs:5000,lateMs:5000}});
  assert.equal(r.state,"review_only");
  assert.deepEqual(r.results.map(x=>"reason" in x && x.reason),["shared_transaction","shared_transaction"]);
});

test("a neighboring day may compete for a transaction even if this visit is inside today's bounds",()=>{
  const first=fixture([{time:"00:00:30"}],[visit("early",15,60)]);
  assert.equal(first.check(undefined,{timing:{earlyMs:0,lateMs:120000}}).reason,"adjacent_day_needed");
  const last=fixture([{time:"23:59:30"}],[visit("late",86340,86390)]);
  assert.equal(last.check(undefined,{timing:{earlyMs:120000,lateMs:0}}).reason,"adjacent_day_needed");
});

test("no matching across scopes, missing video or multiple shoppers",()=>{
  const {day,batch,f,review}=fixture(),g=review();
  assert.throws(()=>reviewOniiVisits(day,batch,[g],{...f,scope:{...f.scope,site:"other"}}),/scope_mismatch/);
  const video={...batch.video,checkout:{...batch.video.checkout,spans:[]}};
  const r=reviewOniiVisits(day,{...batch,video},[g],f);
  assert.equal(r.state,"review_only");
  assert.equal(r.results[0].state,"hold");
  assert.equal(fixture([{}],[{...main,probablePeople:2}]).check().state,"hold");
  assert.equal(reviewOniiVisits({mode:"off",reason:"disabled"},batch,[g],f).state,"off");
});

test("a distant video gap does not erase valid visits but a gap in the calibrated window blocks review",()=>{
  const {day,batch,f,review}=fixture();
  function limited(before:number) {
    const spans=[{fromMs:main.fromMs-before,toMs:main.toMs+20000,verified:true,clockConsistent:true}];
    const video={...batch.video,checkout:{...batch.video.checkout,spans}};
    const r=reviewOniiVisits(day,{...batch,video},[review()],{...f,timing:{earlyMs:5000,lateMs:10000}});
    assert.equal(r.state,"review_only");
    assert.equal(r.coverage,"partial");
    return r.results[0].state;
  }
  assert.equal(limited(15000),"compatible");
  assert.equal(limited(14999),"hold");
});

test("a product seen before the exit chapter cannot be projected to the doorway",()=>{
  const chapter=main.chapters[0],middle=new Date(main.fromMs+30000).toISOString();
  const v={...main,expectedChapters:2,chapters:[
    {...chapter,ended_at:middle,tags:["market_local_evidence","market_access_entry_observed"]},
    {...chapter,id:"departure",started_at:middle,tags:["market_local_evidence","market_access_exit_observed"]}]};
  const {review,check}=fixture([{}],[v]),g=review();
  assert.equal(check().state,"compatible");
  assert.equal(check({...g,movements:g.movements.map(u=>({...u,last:[{...u.last[0],atMs:main.fromMs+4000}]}))}).reason,
    "unverified_exit");
});

const period={fromMs:start,toMs:end};
const declared={saleId:"confirmed",paymentStatus:"confirmed",transactionAt:"confirmed",netQuantity:"confirmed",
  itemLines:"confirmed",itemCancellation:"confirmed",reversal:"confirmed"} as const;
const binding={...site,bindingRevision:"cfg",validUntilMs:end+5000,
  source:{...fiscal,provider:"module",timeZone:"America/Sao_Paulo"}};
const transaction={identity:"opaque",revision:"1",atMs:main.fromMs+30000,outcome:"paid" as const,observed:declared,
  paidQuantityMilli:"1000",attemptedQuantityMilli:"2000",itemCancellationObserved:true,
  items:[{sku:"001",quantityMilli:"2000",cancelledMilli:"1000",occurrences:1}]};
const ledger:VisitFiscalSnapshot={...binding,version:1,day:period,completeLedger:true,transactions:[transaction],
  declared,observed:declared};

function fiscalCheck(snapshot:VisitFiscalSnapshot,planSnapshot=snapshot,skus=["001","001"],
  report?:Parameters<typeof runPrivateVisitReview>[2]){
  const source=planSnapshot.source;
  const config={...site,...source,mode:"compare" as const,revision:"cfg",validFromMs:start,
    validUntilMs:end+5000,entrance,checkout};
  const grants=[{...grant,...entrance,role:"entrance" as const,fiscal:null},
    {...grant,...checkout,role:"checkout" as const,fiscal:source}];
  const d=planVisitDay(config,grants,period,visitFiscalRevision(planSnapshot),end+2000);
  assert.equal(d.mode,"compare");
  const scope=d.plan.scope;
  const {batch:b,review,f}=fixture();
  const video={entrance:{...b.video.entrance,scope},checkout:{...b.video.checkout,scope}};
  const batch={video,entrance:{...b.entrance,scope},checkout:{...b.checkout,scope}};
  const g=review(skus);
  const reviews=[{...g,scope,movements:g.movements.map(m=>({...m,
    take:m.take.map(x=>({...x,feed:video[x.feed.role]})),last:m.last.map(x=>({...x,feed:video[x.feed.role]}))}))}];
  const settlement={...f,scope,closure:{...f.closure,scope},snapshot,links:[{...f.links[0],transactionKeys:
    snapshot.transactions.filter(t=>t.atMs>=main.fromMs&&t.atMs<main.toMs).map(t=>t.identity)}]};
  const res=report ? runPrivateVisitReview(config,grants,report,active=>{
    assert.equal(active.plan.policy.customerVisible,false);
    assert.equal(active.plan.scope.assessmentKey,scope.assessmentKey);
    return {batch,reviews,settlement};
  },end+2000):reviewFiscalVisits(d,batch,reviews,settlement);
  if(res.state!=="review_only")return {state:res.state,reason:"reason" in res?res.reason:null};
  const first=res.results[0];
  return {...first,reason:"reason" in first?first.reason:null};
}

test("qualified modules share the private visit engine with separately confirmed line cancellations",()=>{
  const r=fiscalCheck(ledger);
  assert.equal(r.state,"review");
  assert.equal(r.reason,"more_units_observed");
  assert.ok("excess" in r && r.excess===1 && r.paidUnits===1 && r.cancelledUnits===1);
  assert.equal(fiscalCheck(ledger,ledger,["001"]).state,"compatible");
  for(const change of [{itemCancellationObserved:false},{paidQuantityMilli:"2000"},
    {observed:{...declared,itemCancellation:"missing" as const}},
    {items:[{...transaction.items[0],cancelledMilli:"500"}]}])
    assert.equal(fiscalCheck({...ledger,transactions:[{...transaction,...change}]}).state,"hold");
  for(const outcome of ["cancelled","reversed","pending","unknown"] as const) {
    const t={...transaction,outcome,items:[],itemCancellationObserved:null,paidQuantityMilli:null};
    const result=fiscalCheck({...ledger,transactions:[t]});
    assert.equal(result.reason,outcome==="cancelled"?"cancelled_only":outcome==="reversed"?"reversed_only":"payment_unsettled");
  }
  assert.equal(fiscalCheck({...ledger,transactions:[{...transaction,outcome:"reversed",paidQuantityMilli:null,
    observed:{...declared,reversal:"missing"}}]}).state,"hold");
});

test("no match requires a closed, trusted full day and a unique source revision",()=>{
  const outside={...transaction,atMs:main.toMs};
  const s={...ledger,transactions:[outside]};
  assert.equal(fiscalCheck(s).reason,"no_compatible_sale");
  for(const change of [{completeLedger:false},{validUntilMs:end+2000},{transactions:[]},{transactions:[outside,outside]},
    {transactions:[{...outside,atMs:end}]},{observed:{...declared,paymentStatus:"unverified" as const}}])
    assert.equal(fiscalCheck({...s,...change}).state,"hold");
  assert.equal(fiscalCheck({...s,transactions:[{...outside,revision:"2"}]},s).reason,"source_revision_changed");
  for(const change of [{siteId:"other"},{bindingRevision:"other"},{source:{...s.source,moduleId:"other"}},
    {source:{...s.source,provider:"other"}},{source:{...s.source,terminalId:"2"}}])
    assert.throws(()=>fiscalCheck({...s,...change},s),/source_mismatch/);
});

test("TouchPay audit fixture preserves isolated accounts and leaves unverified status pending",()=>{
  const point={id:1,machineBoxId:12};
  const b={...binding,source:{...binding.source,provider:"touchpay"},qualification:null,
    account:{id:"audit-account",siteId:site.siteId,revision:"1",point}};
  const sale={uuid:"fe09b823-379d-48ec-abf4-6abcd0045678",transactionAt:new Date(main.fromMs+5000).toISOString(),
    paymentAmountCents:123,pointOfSaleId:1,items:[{productId:1,quantity:1,priceCents:123,productDescription:"private"}]};
  const audit={day:"2026-10-22",pointOfSaleId:1,totalCents:123,lineCount:1,unitCount:1,sales:[sale]};
  const read={connectionId:b.account.id,revision:b.account.revision,point,audit};
  const s=touchPayVisitSnapshot(b,read,end+500);
  assert.equal(s.transactions[0].outcome,"unknown");
  assert.equal(s.transactions[0].itemCancellationObserved,null);
  assert.equal(s.observed.paymentCompletedAt,undefined);
  assert.equal(fiscalCheck(s).state,"hold");
  assert.doesNotMatch(JSON.stringify(s),/private|fe09b823|audit-account/);
  const other={...point,machineBoxId:13};
  const diff=touchPayVisitSnapshot({...b,account:{...b.account,point:other}},{...read,point:other},end+500);
  assert.notEqual(diff.transactions[0].identity,s.transactions[0].identity);
  for(const change of [{point:other},{connectionId:"other"},{revision:"2"},{audit:{...audit,sales:[]}},
    {audit:{...audit,sales:[sale,sale]}},{audit:{...audit,totalCents:124}},{audit:{...audit,day:"2026-10-21"}}])
    assert.throws(()=>touchPayVisitSnapshot(b,{...read,...change},end+500),/report_unavailable/);
  assert.throws(()=>touchPayVisitSnapshot(b,read,b.validUntilMs),/report_unavailable/);
  const approved={...b,qualification:{approvedSalesOnly:true,completeLedger:true}};
  const qualified=touchPayVisitSnapshot(approved,read,end+500);
  assert.equal(fiscalCheck(qualified,qualified,["1","1"],{kind:"touchpay",binding:approved,read}).reason,"more_units_observed");
  const config={...site,...approved.source,mode:"compare" as const,revision:"cfg",validFromMs:start,validUntilMs:end+5000,entrance,checkout};
  const never=()=>{throw Error("evidence_must_not_be_read");};
  assert.equal(runPrivateVisitReview(config,[],{kind:"touchpay",binding:approved,read},never,end+100).state,"off");
  const grants=[{...grant,...entrance,role:"entrance" as const,fiscal:null},
    {...grant,...checkout,role:"checkout" as const,fiscal:approved.source}];
  assert.equal(runPrivateVisitReview(config,grants,{kind:"touchpay",binding:b,read},never,end+100).state,"hold");
  assert.throws(()=>runPrivateVisitReview({...config,siteId:"other"},grants,{kind:"touchpay",binding:b,read},never,end+100),/source_mismatch/);
  assert.equal(qualified.declared.reversal,"missing");
});

test("Linvix qualifies only verified terminals, no inferred cancellation, no counting measures",()=>{
  const b={...binding,source:{...binding.source,provider:"linvix"},terminalAndPaymentTimeVerified:true,
    qualification:{approvedSalesOnly:true,completeLedger:true}};
  const report=(unit:string)=>({version:1 as const,localDate:"2026-10-22",lines:1,unitsMilli:2000,totalCents:222,
    sales:[{sourceSaleId:"42",paymentCompletionAt:new Date(main.fromMs+5000).toISOString(),unitsMilli:2000,totalCents:222,
      fiscalDetails:{version:1 as const,items:[{lineId:"1",productCode:"001",name:"private",unit,quantity:"2.000",
        cancelledQuantity:"0.000",unitPrice:"1.1100",totalAmount:"2.22",discount:"0.00",recordedAt:null,cancelledAt:null}]}}]});
  const s=linvixVisitSnapshot(b,report("UN"),end+300);
  assert.equal(fiscalCheck(s,s,undefined,{kind:"linvix",binding:b,read:report("UN")}).state,"compatible");
  assert.equal(s.observed.itemCancellation,"missing");
  assert.equal(fiscalCheck(linvixVisitSnapshot(b,report("KG"),end+300)).state,"hold");
  assert.throws(()=>linvixVisitSnapshot({...b,terminalAndPaymentTimeVerified:false},report("UN"),end+300));
  assert.throws(()=>linvixVisitSnapshot(b,{...report("UN"),unitsMilli:1},end+300));
});

test("authorized module receipt feeds both the private review and the exact signed-panel anchor",()=>{
  const source={...binding.source,provider:"syndata"};
  const b={...binding,source,cameraId:checkout.cameraId,zoneId:"counter-zone",
    qualification:{approvedSalesOnly:false,completeLedger:true}};
  const {moduleId,branchCode,terminalId,provider}=source;
  const row={module_id:moduleId,sale_id:"127",terminal_id:terminalId,revision:5,
    receipt:{source:provider,branchCode,terminalId,saleId:"127",receivedAt:new Date(transaction.atMs).toISOString(),
      openedAt:null,hasPaymentRecord:true,isReversed:false,registeredUnits:"1.000",cancelledUnits:"1.000",
      totalAmount:"1.00",fiscalDetails:{version:1,items:[{lineId:"1",productCode:"001",name:"private",unit:"UN",
        quantity:"2.000",cancelledQuantity:"1.000",unitPrice:"1.0000",totalAmount:"1.00",discount:"0.00",
        recordedAt:null,cancelledAt:null}]}}};
  const sale=projectModuleSale({id:moduleId,provider,branch_code:branchCode},row,
    [{module_id:moduleId,terminal_id:terminalId,camera_id:b.cameraId,zone_id:b.zoneId}]);
  assert.ok(sale);
  const read={...site,day:period,total:1,limited:false,sales:[sale]};
  const s=moduleVisitSnapshot(b,read,end+10);
  const result=fiscalCheck(s,s,undefined,{kind:"module",binding:b,read});
  assert.equal(result.reason,"more_units_observed");
  assert.ok("cancelledUnits" in result && result.cancelledUnits===1);
  assert.throws(()=>moduleVisitSnapshot(b,{...read,limited:true},end+10));
  assert.throws(()=>moduleVisitSnapshot({...b,zoneId:"neighbor"},read,end+10));
  const detail=localMonitoringSale(sale,"Caixa");
  assert.ok(detail);
  const panel={...site,provider,moduleId,branchCode,terminalId,zoneId:b.zoneId,zonePolygonHash:"0".repeat(64),cameras:[
    {agentId:entrance.agentId,profileId:entrance.profileRevision,planCode:"standard"},
    {agentId:checkout.agentId,profileId:checkout.profileRevision,planCode:"intensive"}] as const};
  const anchor=rubiFiscalAnchor(site.organizationId,detail,panel,b.cameraId);
  assert.ok(anchor);
  assert.notEqual(anchor.revision,rubiFiscalAnchor(site.organizationId,{...detail,localRevision:6},panel,b.cameraId)?.revision);
  assert.equal(rubiFiscalAnchor(site.organizationId,detail,panel,"neighbor"),null);
  assert.doesNotMatch(JSON.stringify({result,anchor}),/private|syndata:/);
});

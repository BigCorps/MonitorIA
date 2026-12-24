import assert from "node:assert/strict";
import test from "node:test";
import {planVisitDay, type VisitInputs} from "../src/lib/visit-day";
import type {EntranceSession} from "../src/lib/visit-journeys";
import type {GoodsReview} from "../src/lib/visit-goods";
import {normalizeOniiDailyRows} from "../src/pdv/onii-daily-snapshot";
import {oniiVisitRevision,reviewOniiVisits,type VisitSettlement} from "../src/pdv/visit-reconciliation";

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

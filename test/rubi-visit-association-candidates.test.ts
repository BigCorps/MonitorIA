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


const opt={includeAssociationCandidates:true} as const;
function links(r:ReturnType<typeof reviewOniiVisits>){
 assert.equal(r.state,"review_only");
 if(r.state!=="review_only")throw Error("expected_review_only");
 assert.ok(r.associationCandidates);
 return r.associationCandidates!;
}
test("one independent fiscal relation survives pending inventory without declaring quantity",()=>{
 const {day,batch,f}=fixture();
 const r=reviewOniiVisits(day,batch,[],f,opt);
 const [a]=links(r);
 assert.equal(a.kind,"linked_receipts");
 assert.deepEqual(a.transactionKeys,[f.snapshot.transactions[0].identity]);
 assert.equal(a.publication,"pending_independent_authority");
 assert.equal(r.state,"review_only");
 if(r.state==="review_only")assert.equal(r.results[0].state,"hold");
 const old=reviewOniiVisits(day,batch,[],f);
 assert.equal("associationCandidates" in old,false);
});
test("settled isolated empty neighborhood is no compatible receipt, not a loss conclusion",()=>{
 const {day,batch,f}=fixture([{time:"00:11:00"}]);
 const [a]=links(reviewOniiVisits(day,batch,[],f,opt));
 assert.equal(a.kind,"no_compatible_receipt");
 assert.deepEqual(a.transactionKeys,[]);
 assert.equal(a.individualAttribution,"unconfirmed");
});
test("a cancellation is one exact fiscal relation but pending status is not eligible",()=>{
 const cancelled=fixture([{status:"Cancelada"}]);
 const [a]=links(reviewOniiVisits(cancelled.day,cancelled.batch,[],cancelled.f,opt));
 assert.equal(a.kind,"linked_receipts");
 const pending=fixture([{status:"Pendente"}]);
 assert.deepEqual(links(reviewOniiVisits(pending.day,pending.batch,[],pending.f,opt)),[]);
});
test("mere time correlation, unresolved alternatives or shared candidates never yield signed handoff",()=>{
 const {day,batch,f}=fixture();
 const link=f.links[0];
 for(const edit of [{basis:"time_only" as const},{alternativesResolved:false},{transactionKeys:[]}])
  assert.deepEqual(links(reviewOniiVisits(day,batch,[],{...f,links:[{...link,...edit}]},opt)),[]);
 const overlap=fixture([{time:"00:11:02"}],[main,visit("next",665,750)]);
 assert.deepEqual(links(reviewOniiVisits(overlap.day,overlap.batch,[],{...overlap.f,timing:{earlyMs:5000,lateMs:5000}},opt)),[]);
});
test("incomplete closure, unverified cameras and unapproved chapter leave no candidate",()=>{
 const {day,batch,f}=fixture();
 const r=reviewOniiVisits(day,batch,[],{...f,allChannelsSettled:false},opt);
 assert.equal(r.state,"hold");
 const video={...batch.video,checkout:{...batch.video.checkout,spans:[]}};
 assert.deepEqual(links(reviewOniiVisits(day,{...batch,video},[],f,opt)),[]);
});

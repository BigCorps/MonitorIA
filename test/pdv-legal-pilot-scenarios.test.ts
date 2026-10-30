import test from "node:test";
import assert from "node:assert/strict";
import { evaluateTrackedConference } from "../src/pdv-legal/temporal-conference";
import { scenarios,time,zone } from "./fixtures/pdv-visual-scenarios";
import { assessClipCoverage } from "../src/pdv-legal/clip-coverage";
import { trackObjects } from "../src/pdv-legal/object-tracker";
import { compareCheckout } from "../src/pdv-legal/reconciliation";
for(const scenario of scenarios)test(`SINTÉTICO ${scenario.id}: ${scenario.name}`,()=>{
  const input={sequence:{frames:scenario.frames,zone,direction:"left-to-right" as const,startedAt:time(0),endedAt:time(2000)},
    branchId:"37766",terminalId:"A",clockOffsetSeconds:0,maxGapMs:250,sales:scenario.sales,uniqueSessionForSale:true,unitsComparable:true};
  if(scenario.id===6)assert.equal(evaluateTrackedConference({...input,sales:[]}).status,"waiting_sale");
  const result=evaluateTrackedConference(input);
  assert.equal(result.status,scenario.expected);
  // Ground truth IDs supplied by fixture. No pixel detector or SKU validation here.
  assert.ok(!JSON.stringify(result).includes("COUPON_ONLY"));
});
test("SINTÉTICO: intervalo solicitado não prova cobertura de pixels e lacunas são explícitas",()=>{
  assert.equal(assessClipCoverage(time(0),time(2000),[{assetId:"a",startedAt:time(0),endedAt:time(2000),timingVerified:false}]).reason,"timing_unverified");
  const gaps=assessClipCoverage(time(0),time(2000),[{assetId:"a",startedAt:time(500),endedAt:time(1500),timingVerified:true}]);
  assert.equal(gaps.reason,"clip_gap");assert.equal(gaps.gaps.length,2);
});
test("SINTÉTICO: rastreador preserva objetos separados e recusa associação ambígua",()=>{
  const o=(x:number)=>({box:[x,.1,x+.15,.25],classId:39,confidence:.99});
  const separate=trackObjects([0,250,500].map(ms=>({timestamp:time(ms),objects:[o(.1),o(.7)]})));
  assert.deepEqual(separate.frames.map(f=>f.objects.map(o=>o.trackId)),Array(3).fill(["track-1","track-2"]));
  assert.deepEqual(separate.uncertainties,[]);
  const ambiguous=trackObjects([{timestamp:time(0),objects:[o(.1),o(.2)]},{timestamp:time(250),objects:[o(.15)]}]);
  assert.ok(ambiguous.uncertainties.includes("identity_ambiguous"));
  assert.throws(()=>trackObjects([{timestamp:time(250),objects:[]},{timestamp:time(0),objects:[]}]));
});
test("SINTÉTICO: totais inconsistentes não conciliam mesmo com contagem aparente igual",()=>{
  const sale=scenarios[0].sales[0];
  const result=compareCheckout({branchId:"37766",terminalId:"A",observedUnits:1,countConfidence:1,clockOffsetSeconds:0,startedAt:time(0),endedAt:time(2000)},[{...sale,items:[]}]);
  assert.deepEqual(result,{status:"inconclusive",reason:"quantity_semantics"});
});

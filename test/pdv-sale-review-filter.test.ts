import test from "node:test";
import assert from "node:assert/strict";
import {filterRecentPdvSales,type PdvReviewEvidence} from "../src/pdv-legal/sales-review-filter";

const sales=[{key:"complete"},{key:"difference"},{key:"partial"},{key:"missing"},{key:"pending"}];
const visuals=new Map<string,PdvReviewEvidence>([
  ["complete",{status:"analyzed",videoStatus:"ready",comparison:{status:"no_clear_difference"}}],
  ["difference",{status:"analyzed",videoStatus:"ready",comparison:{status:"possible_difference"}}],
  ["partial",{status:"analyzed",videoStatus:"ready",comparison:{status:"inconclusive"}}],
  ["pending",{status:"pending",videoStatus:"incomplete"}],
]);
const keys=(items:readonly {key:string}[])=>items.map(i=>i.key);
test("PDV visual filters never label uncertain or missing evidence as a confirmed difference",()=>{
  assert.deepEqual(keys(filterRecentPdvSales(sales,visuals,"all")),keys(sales));
  assert.deepEqual(keys(filterRecentPdvSales(sales,visuals,"difference")),["difference"]);
  assert.deepEqual(keys(filterRecentPdvSales(sales,visuals,"apparently_ok")),["complete"]);
  assert.deepEqual(keys(filterRecentPdvSales(sales,visuals,"missing")),["missing","pending"]);
  assert.deepEqual(keys(filterRecentPdvSales(sales,visuals,"review")),["partial","missing","pending"]);
});
test("PDV filter preserves the original data and ordering",()=>{
  const list=[{key:"pending",quantity:1},{key:"difference",quantity:2},{key:"missing",quantity:3}];
  assert.deepEqual(keys(filterRecentPdvSales(list,visuals,"review")),["pending","missing"]);
  assert.deepEqual(keys(list),["pending","difference","missing"]);
});

test("filtros visuais retornam uma lista vazia quando nenhuma venda corresponde",()=>{
  const onlyComplete=sales.slice(0,1);
  for(const filter of ["difference","review","missing"] as const)
    assert.deepEqual(filterRecentPdvSales(onlyComplete,visuals,filter),[]);
});

import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {comparePdvSaleItems,countProbablePdvItems} from "../src/pdv-legal/sale-visual-comparison";

const uuid1="00000000-0000-4000-8000-000000000001";
const uuid2="00000000-0000-4000-8000-000000000002";
const sample={version:1,sessionActivity:"checkout",uncertainties:[] as string[],
  tracks:[{trackId:"t1",confidence:0.82,probableClass:"produce",
    movements:[{movement:"presented",confidence:0.76,evidenceIds:[uuid1,uuid2]}]}]};
test("PDV counts only known, sufficiently seen product trajectories",()=>{
  const result=countProbablePdvItems(sample,{sessionComplete:true,maximumGapMs:400});
  assert.deepEqual(result,{possibleItems:1,uncertainTracks:0,limited:false});
  const ambiguous=countProbablePdvItems({...sample,uncertainties:["occlusion"],
    tracks:[...sample.tracks,{trackId:"t2",confidence:0.9,probableClass:"unknown",
      movements:[{movement:"occluded",confidence:0.8,evidenceIds:[uuid1,uuid2]}]}]},
    {sessionComplete:false,maximumGapMs:900});
  assert.deepEqual(ambiguous,{possibleItems:1,uncertainTracks:1,limited:true});
  assert.equal(countProbablePdvItems({...sample,tracks:[sample.tracks[0],sample.tracks[0]]},
    {sessionComplete:true,maximumGapMs:100}),null);
  assert.equal(countProbablePdvItems({tracks:[{}]},null),null);
});
test("counts each distinct product sitting on checkout counter exactly once",()=>{
 const onCounter=(trackId:string,cls="packaged_item",confidence=.9)=>({
   trackId,probableClass:cls,confidence,
   movements:[{movement:"on_counter",confidence:.9,evidenceIds:[uuid1,uuid2]},
              {movement:"on_counter",confidence:.85,evidenceIds:[uuid1,uuid2]}],
 });
 const twoSimilar={version:1,sessionActivity:"checkout",uncertainties:[],
   tracks:[onCounter("same-brand-a"),onCounter("same-brand-b")]};
 const sameProduct={...twoSimilar,tracks:[onCounter("one-product")]};
 assert.deepEqual(countProbablePdvItems(twoSimilar,{sessionComplete:false,maximumGapMs:1300}),
   {possibleItems:2,uncertainTracks:0,limited:true});
 assert.equal(countProbablePdvItems(sameProduct,{sessionComplete:false,maximumGapMs:1300})?.possibleItems,1);
 const unknown={...twoSimilar,tracks:[onCounter("recognized"),onCounter("unidentifiable","unknown",.95)]};
 const personal={...twoSimilar,tracks:[onCounter("phone","other_object",.99)]};
 assert.equal(countProbablePdvItems(personal,{sessionComplete:true,maximumGapMs:100})?.possibleItems,0);
 assert.equal(countProbablePdvItems(unknown,{sessionComplete:false,maximumGapMs:1300})?.possibleItems,1);
 assert.equal(countProbablePdvItems({...twoSimilar,tracks:[onCounter("no-confidence","packaged_item",.3)]},
   {sessionComplete:false,maximumGapMs:1300})?.possibleItems,0);
 assert.equal(countProbablePdvItems({...twoSimilar,tracks:[onCounter("one"),onCounter("one")]},
   {sessionComplete:false,maximumGapMs:1300}),null);
});

test("only a visual estimate ABOVE the fiscal units is a possible difference",()=>{
 const base={registeredUnits:3,cancelledUnits:0,possibleItems:2,limited:true,videoReady:true};
 const partial=comparePdvSaleItems(base);
 assert.equal(partial.status,"inconclusive");
 assert.equal(partial.recommendVideo,false);
 // Fewer products seen than registered is never an inconsistency, even with full coverage.
 const fewer=comparePdvSaleItems({...base,limited:false});
 assert.equal(fewer.status,"inconclusive");
 assert.equal(fewer.recommendVideo,false);
 const possible=comparePdvSaleItems({...base,possibleItems:4,limited:false});
 assert.equal(possible.status,"possible_difference");
 assert.equal(possible.recommendVideo,true);
 const equal=comparePdvSaleItems({...base,limited:false,possibleItems:3});
 assert.equal(equal.status,"no_clear_difference");
 assert.equal(equal.recommendVideo,false);
 assert.equal(comparePdvSaleItems({...base,possibleItems:null,limited:false}).status,"inconclusive");
 assert.equal(comparePdvSaleItems({...base,hasPaymentRecord:false,limited:false}).status,"inconclusive");
 assert.equal(comparePdvSaleItems({...base,registeredUnits:3.5,limited:false}).status,"inconclusive");
 // registeredUnits is already net of cancelled lines: do not subtract twice.
 const partialCancel=comparePdvSaleItems({registeredUnits:2,cancelledUnits:1,possibleItems:2,limited:false,videoReady:true});
 assert.equal(partialCancel.fiscalUnits,2);
 assert.equal(partialCancel.status,"no_clear_difference");
 assert.equal(comparePdvSaleItems({...base,possibleItems:2,limited:true,videoReady:true}).recommendVideo,false);
});
test("Dreams Food noon cutoff is service-only and applied before customer sales queries",()=>{
 const sql=readFileSync("supabase/migrations/20261112195148_pdv_customer_cutoff_and_visual_count_readonly.sql","utf8");
 assert.match(sql,/2026-11-12T15:00:00\+00/);
 assert.match(sql,/ENABLE ROW LEVEL SECURITY/);
 assert.match(sql,/REVOKE ALL ON public.pdv_customer_visibility_floors FROM public,anon,authenticated/);
 const code=readFileSync("src/pdv-legal/monitoring-sales.ts","utf8");
 assert.match(code,/from\("pdv_customer_visibility_floors"\)/);
 assert.match(code,/if\(floor.error\)return inactiveSnapshot\(\)/);
 assert.match(code,/\.gte\("received_at",effectiveFrom\)/);
 assert.match(code,/if\(visibleFrom\)query=query\.gte\("opened_at",visibleFrom\)/);
});

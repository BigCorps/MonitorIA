import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {comparePdvSaleItems,countProbablePdvItems} from "../src/pdv-legal/sale-visual-comparison";

const uuid1="00000000-0000-4000-8000-000000000001";
const uuid2="00000000-0000-4000-8000-000000000002";
const uuid3="00000000-0000-4000-8000-000000000003";
const uuid4="00000000-0000-4000-8000-000000000004";
const uuid5="00000000-0000-4000-8000-000000000005";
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
 const onCounter=(trackId:string,cls="packaged_item",confidence=.9,ids=[uuid1,uuid2])=>({
   trackId,probableClass:cls,confidence,
   movements:[{movement:"on_counter",confidence:.9,evidenceIds:ids},
              {movement:"on_counter",confidence:.85,evidenceIds:ids}],
 });
 const twoSimilar={version:1,sessionActivity:"checkout",uncertainties:[],
   tracks:[onCounter("same-brand-a"),onCounter("same-brand-b","packaged_item",.9,[uuid3,uuid4])]};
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

test("Dreams Foods 25/11 18:08: overlapping AI tracks cannot inflate 2 fiscal items to 5",()=>{
 const track=(trackId:string,ids:string[],cls="packaged_item")=>({
   trackId,confidence:.82,probableClass:cls,
   movements:[{movement:"on_counter",confidence:.72,evidenceIds:ids},
              {movement:"presented",confidence:.69,evidenceIds:ids}],
 });
 // The real model proposed five product tracks chained through the same
 // evidence frames, plus a phone. Shared evidence does not certify identity.
 const observation={version:1,sessionActivity:"checkout",
   uncertainties:["occlusion","fast_motion","identity_ambiguous","incomplete_trajectory"],
   tracks:[
     track("product-1",[uuid1,uuid2]),
     track("product-2",[uuid2,uuid3]),
     track("product-3",[uuid3,uuid4]),
     track("product-4",[uuid4,uuid5]),
     track("product-5",[uuid2,uuid4]),
     track("personal-phone",[uuid4,uuid5],"other_object"),
   ],
 };
 const result=countProbablePdvItems(observation,{sessionComplete:false,maximumGapMs:1474});
 assert.deepEqual(result,{possibleItems:1,uncertainTracks:5,limited:true});
 const comparison=comparePdvSaleItems({
   registeredUnits:2,cancelledUnits:0,possibleItems:result!.possibleItems,
   limited:result!.limited,videoReady:true,
 });
 assert.equal(comparison.status,"possible_difference");
 assert.equal(comparison.recommendVideo,true);
 assert.match(comparison.summary,/pode não ter visto todos os itens/);
});

test("distinct nonoverlapping product evidence still permits a review; overlapping evidence stays limited",()=>{
 const track=(trackId:string,ids:string[])=>({
   trackId,confidence:.95,probableClass:"packaged_item",
   movements:[{movement:"presented",confidence:.91,evidenceIds:ids}],
 });
 const distinct={version:1,sessionActivity:"checkout",uncertainties:[],
   tracks:[track("a",[uuid1,uuid2]),track("b",[uuid3,uuid4]),track("c",[uuid5,uuid1.replace(/1$/,"6")])]};
 const estimate=countProbablePdvItems(distinct,{sessionComplete:true,maximumGapMs:400});
 assert.deepEqual(estimate,{possibleItems:3,uncertainTracks:0,limited:false});
 assert.equal(comparePdvSaleItems({registeredUnits:2,cancelledUnits:0,
   possibleItems:estimate!.possibleItems,limited:estimate!.limited,videoReady:true}).status,
   "possible_difference");
 const overlap={...distinct,tracks:[track("a",[uuid1,uuid2]),track("b",[uuid2,uuid3])]};
 const grouped=countProbablePdvItems(overlap,{sessionComplete:true,maximumGapMs:400});
 assert.deepEqual(grouped,{possibleItems:1,uncertainTracks:1,limited:true});
});

test("any positive unequal estimate is a possible difference, never missing or zero estimates",()=>{
 const base={registeredUnits:3,cancelledUnits:0,possibleItems:2,limited:true,videoReady:true};
 const partial=comparePdvSaleItems(base);
 assert.equal(partial.status,"possible_difference");
 assert.equal(partial.recommendVideo,true);
 // Fewer visible products may result from limited coverage, but should be reviewable.
 const fewer=comparePdvSaleItems({...base,limited:false});
 assert.equal(fewer.status,"possible_difference");
 assert.equal(fewer.recommendVideo,true);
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
 assert.equal(comparePdvSaleItems({...base,possibleItems:2,limited:true,videoReady:true}).recommendVideo,true);
 assert.equal(comparePdvSaleItems({...base,possibleItems:0}).status,"inconclusive");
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

test("attended supermarket counts a corroborated group, not duplicate tracks or independent snapshots",()=>{
 const track=(trackId:string,ids=[uuid1,uuid2],probableClass="packaged_item",confidence=.92)=>({trackId,probableClass,confidence,movements:[{movement:"presented",confidence:.88,evidenceIds:ids}]});
 const coverage={sessionComplete:false,maximumGapMs:1500};
 const base={version:1,sessionActivity:"checkout",uncertainties:[],tracks:[track("a"),track("b"),track("c"),track("d",[uuid3,uuid4]),track("duplicate-a"),track("phone",[uuid1,uuid2],"other_object")]};
 const group={trackIds:["a","b","c"],evidenceIds:[uuid1,uuid2],confidence:.95};
 assert.equal(countProbablePdvItems(base,coverage)?.possibleItems,2);
 assert.deepEqual(countProbablePdvItems({...base,distinctTrackGroups:[group]},coverage),{possibleItems:4,uncertainTracks:2,limited:true});
 const overlapping={trackIds:["b","c","duplicate-a"],evidenceIds:[uuid1,uuid2],confidence:.95};
 assert.equal(countProbablePdvItems({...base,distinctTrackGroups:[group,overlapping]},coverage)?.possibleItems,4);
 for(const invalid of [
  {...group,trackIds:["a","a","b"]},
  {...group,trackIds:["a","b","phone"]},
  {...group,trackIds:["a","b","d"]},
  {...group,evidenceIds:[uuid1,uuid1]},
  {...group,evidenceIds:[uuid1,uuid5]},
  {...group,confidence:.84},
 ])assert.equal(countProbablePdvItems({...base,distinctTrackGroups:[invalid]},coverage)?.possibleItems,2);
 assert.equal(countProbablePdvItems({...base,sessionActivity:"uncertain",distinctTrackGroups:[group]},coverage)?.possibleItems,2);
 const snapshot={...base,counterSnapshots:[{evidenceId:uuid1,visibleItems:9,confidence:.95},{evidenceId:uuid2,visibleItems:9,confidence:.95}]};
 assert.equal(countProbablePdvItems(snapshot,coverage)?.possibleItems,2);
});

test("appearance estimates remain partial and never sum with trajectories or across frames",()=>{
 const coverage={sessionComplete:true,maximumGapMs:400};
 const possibleProductSnapshots=[{evidenceId:uuid1,possibleItems:3,confidence:.88},{evidenceId:uuid2,possibleItems:2,confidence:.82}];
 assert.deepEqual(countProbablePdvItems({...sample,possibleProductSnapshots},coverage),{possibleItems:3,uncertainTracks:0,limited:true});
 assert.deepEqual(countProbablePdvItems({...sample,tracks:[],possibleProductSnapshots},coverage),{possibleItems:3,uncertainTracks:0,limited:true});
 assert.equal(countProbablePdvItems({...sample,sessionActivity:"uncertain",possibleProductSnapshots},coverage)?.possibleItems,1);
 assert.equal(countProbablePdvItems(sample,coverage)?.possibleItems,1);
});

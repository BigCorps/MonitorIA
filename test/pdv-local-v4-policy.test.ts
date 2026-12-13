import test from "node:test";
import assert from "node:assert/strict";
import {contextualEvidenceCount,contextualObservedCount,requiresContextualReview,finalizeV4Sale} from "../src/pdv-legal/local-pdv-v4-policy";
const fiscal={registeredUnits:2,cancelledUnits:0,hasPaymentRecord:true,isReversed:false,revision:"a".repeat(64)};
const group={description:"Latas",quantity:2,frameNumbers:[1,3]};
const supported={visibility:"sufficient",distinctGroups:[group],zeroObserved:false,zeroEvidenceFrames:[],uncertainty:"none"};
const route={fiscal,qwen:2,qwenLimited:false,luna:2,lunaLimited:false,simultaneous:2};
test("V4 accepts evidence-supported groups but not duplicated or invalid frames",()=>{
 assert.equal(contextualEvidenceCount(supported,4),2);
 assert.equal(contextualEvidenceCount({...supported,distinctGroups:[group,group]},4),null);
 assert.equal(contextualEvidenceCount({...supported,distinctGroups:[{...group,frameNumbers:[1,5]}]},4),null);
 assert.equal(contextualEvidenceCount({...supported,distinctGroups:[{...group,frameNumbers:[1,1]}]},4),null);
 assert.equal(contextualEvidenceCount({...supported,uncertainty:"occlusion"},4),null);
 assert.equal(contextualEvidenceCount({...supported,visibility:"partial"},4),null);
});
test("zero requires explicit evidence and is distinct from unknown",()=>{
 const zero={...supported,distinctGroups:[],zeroObserved:true,zeroEvidenceFrames:[1,4]};
 assert.equal(contextualEvidenceCount(zero,4),0);
 assert.equal(contextualEvidenceCount({...zero,zeroEvidenceFrames:[]},4),null);
 assert.equal(contextualEvidenceCount({...zero,zeroObserved:false},4),null);
});
test("independent evidence agreement avoids contextual call; discordance requires it",()=>{
 assert.equal(requiresContextualReview(route),false);
 for(const change of [{qwen:null},{qwenLimited:true},{luna:1},{lunaLimited:true},{simultaneous:null}])assert.equal(requiresContextualReview({...route,...change}),false);
 for(const change of [{fiscal:{...fiscal,registeredUnits:3}},{fiscal:{...fiscal,cancelledUnits:1}}]){
  assert.equal(requiresContextualReview({...route,...change}),true);
 }
 assert.equal(requiresContextualReview({...route,fiscal:null}),false);
});
const finalInput={fiscal,independentCount:2,contextualRequired:false,contextualCount:null,receiptUnchanged:true,completeVideo:true};
test("only a supported final count is published, and fiscal context does not force agreement",()=>{
 assert.equal(finalizeV4Sale(finalInput).state,"compatible");
 const divergent=finalizeV4Sale({...finalInput,contextualRequired:true,contextualCount:3});
 assert.equal(divergent.state,"difference");
 assert.equal(divergent.found,3);
 assert.equal(finalizeV4Sale({...finalInput,contextualRequired:true}).state,"unverified");
 const zero=finalizeV4Sale({...finalInput,contextualRequired:true,contextualCount:0});
 assert.equal(zero.found,0);assert.equal(zero.state,"difference");
});
test("changed receipts, incomplete media and reversed fiscal records fail closed",()=>{
 for(const change of [{receiptUnchanged:false},{completeVideo:false},{fiscal:{...fiscal,isReversed:true}}]){
  const result=finalizeV4Sale({...finalInput,...change});
  assert.equal(result.state,"unverified");assert.equal(result.found,null);
 }
});
test("cancelled zero-unit receipt is a reviewable divergence even with a payment flag",()=>{
 const result=finalizeV4Sale({...finalInput,fiscal:{...fiscal,registeredUnits:0,cancelledUnits:2},contextualRequired:true,contextualCount:null});
 assert.equal(result.state,"difference");assert.equal(result.found,null);assert.match(result.summary,/não indica perda/);
});

test("partial observation with cited matching quantity is operationally compatible",()=>{
 const partial={...supported,visibility:"partial",uncertainty:"identity_ambiguous"};
 assert.equal(contextualEvidenceCount(partial,4),null);
 assert.equal(contextualObservedCount(partial,4),2);
 assert.equal(contextualObservedCount({...partial,distinctGroups:[group,group]},4),null);
 assert.equal(contextualObservedCount({...partial,distinctGroups:[],zeroObserved:true,zeroEvidenceFrames:[1,4]},4),null);
 const result=finalizeV4Sale({...finalInput,contextualRequired:true,contextualCount:null,observedCount:2});
 assert.equal(result.state,"compatible");assert.equal(result.found,2);assert.match(result.summary,/compatível/);
 const changed=finalizeV4Sale({...finalInput,contextualRequired:true,contextualCount:null,observedCount:2,receiptUnchanged:false});
 assert.equal(changed.found,null);
});

test("V4 queue filters previously processed clips before oldest-first bounded selection",async()=>{
 const {readFileSync}=await import("node:fs");
 const source=readFileSync("app/api/pdv/local-inference/route.ts","utf8");
 assert.match(source,/prior_result:pdv_local_inference_results!pdv_local_inference_results_clip_id_fkey\(clip_id\)/);
 assert.match(source,/if\(engine==="hybrid-v4"\)candidates=candidates\.gte\("ready_at",w\.v4_started_at\)\.eq\("part_count",1\)\.is\("prior_result",null\)/);
 assert.match(source,/candidates\.order\("ready_at",\{ascending:engine==="hybrid-v4"\|\|multipartFallback\}\)\.order\("id",\{ascending:true\}\)\.limit\(30\)/);
 // The bounded scan may be full of completed recent receipts, but the oldest
 // eligible unprocessed receipt must still be visible.
 const rows=Array.from({length:70},(_,i)=>({id:i,processed:i!==0&&i!==15&&i!==69}));
 assert.deepEqual(rows.filter(r=>!r.processed).sort((a,b)=>a.id-b.id).slice(0,30).map(r=>r.id),[0,15,69]);
});

test("V4 worker fallback excludes single-part jobs and terminal results before the bounded scan",async()=>{
 const {readFileSync}=await import("node:fs");
 const source=readFileSync("app/api/pdv/local-inference/route.ts","utf8");
 assert.match(source,/const multipartFallback=engine==="hybrid-v3"&&v4Enabled/);
 assert.match(source,/if\(multipartFallback\)candidates=candidates\.gte\("ready_at",w\.v4_started_at\)\.gt\("part_count",1\)\.is\("prior_result",null\)/);
 const rows=Array.from({length:70},(_,i)=>({id:i,parts:i<3?2:1,processed:i===1}));
 assert.deepEqual(rows.filter(r=>r.parts>1&&!r.processed).sort((a,b)=>a.id-b.id).slice(0,30).map(r=>r.id),[0,2]);
});

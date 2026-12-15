import assert from "node:assert/strict";
import {test} from "node:test";
import {legacyMultipartManifest,selectJointFrames,runJointReview,legacyCustomerFinal,type LegacyPart} from "../src/pdv-legal/legacy-multipart-policy";
const start=Date.parse("2026-12-14T12:00:00Z"),now=start+1;
const parts=(n:number):LegacyPart[]=>Array.from({length:n},(_,i)=>({id:"clip-"+i,organization_id:"org",camera_id:"cam",agent_id:"agent",zone_id:"zone",analysis_zone_id:"frozen-zone",branch_code:"1",terminal_id:"2",sale_id:"123",local_module_id:"module",part_index:i,part_count:n,status:"ready",visual_submitted:true,expires_at:new Date(start+86400000).toISOString(),content_sha256:i.toString(16).padStart(64,"0"),byte_size:100000,actual_duration_seconds:60,requested_start_at:new Date(start+i*60000).toISOString(),requested_end_at:new Date(start+(i+1)*60000).toISOString()}));
test("legacy multipart requires all parts and the same frozen scope; one-video flow stays separate",()=>{
 assert.equal(legacyMultipartManifest(parts(1),"module",now),null);
 for(const n of [2,3,5,6,8]){
  const p=parts(n),m=legacyMultipartManifest(p,"module",now);assert.equal(m?.manifest.length,n);
  assert.equal(legacyMultipartManifest(p.slice(1),"module",now),null);
  assert.equal(legacyMultipartManifest(p.map((x,i)=>i===1?{...x,terminal_id:"3"}:x),"module",now),null);
  assert.equal(legacyMultipartManifest(p.map((x,i)=>i===1?{...x,analysis_zone_id:"changed"}:x),"module",now),null);
  assert.equal(legacyMultipartManifest(p.map((x,i)=>i===1?{...x,status:"pending"}:x),"module",now),null);
 }
});
test("one chronological budget covers every part even when there are six or eight clips",()=>{
 for(const n of [2,3,6,8]){
  const m=legacyMultipartManifest(parts(n),"module",now)!;
  const frames=m.manifest.flatMap(p=>Array.from({length:24},(_,i)=>({partIndex:p.partIndex,offsetMs:p.startMs+1000+i*2000,evidenceId:p.clipId+"-"+i,sha256:p.clipId+"-"+i,score:i%5})));
  for(const cap of [12,32,48]){
   const selected=selectJointFrames(frames,m.manifest,cap);
   assert.ok(selected.length<=cap);assert.equal(new Set(selected.map(f=>f.partIndex)).size,n);
   assert.ok(selected.every((f,i)=>i===0||f.offsetMs>selected[i-1]!.offsetMs));
  }
 }
});
const fiscal={registeredUnits:5,cancelledUnits:0,hasPaymentRecord:true,isReversed:false,revision:"a".repeat(64)};
test("only call the next independent or contextual pass after mismatch",async()=>{
 for(const expected of [1,2,3]){
  const calls:number[]=[];const pass=(i:number)=>async()=>{calls.push(i);return {count:i===expected?5:2,usage:{providerCalls:1}}};
  const r=await runJointReview(fiscal,{first:pass(1),second:pass(2),third:pass(3),authorize:async()=>true});
  assert.equal(r.stage,expected);assert.equal(r.final.state,"compatible");assert.equal(r.final.found,5);assert.equal(calls.length,expected);
 }
});
test("different conclusive counts and insufficient evidence remain distinct",async()=>{
 const pass=(count:number|null)=>async()=>({count,usage:{}});
 const base={first:pass(2),second:pass(3),authorize:async()=>true};
 const different=await runJointReview(fiscal,{...base,third:pass(4)});assert.equal(different.final.state,"difference");
 const uncertain=await runJointReview(fiscal,{...base,third:pass(null)});assert.equal(uncertain.final.state,"unverified");assert.equal(uncertain.final.found,2);
});
test("scope or receipt change prevents further paid calls and publication",async()=>{
 let checks=0,calls=0;const pass=async()=>{calls++;return {count:2,usage:{}}};
 await assert.rejects(runJointReview(fiscal,{first:pass,second:pass,third:pass,authorize:async()=>++checks<2}),/joint_source_changed/);
 assert.equal(calls,1);
});

test("Bom Preco keeps a positive estimate as an indicative comparison; raw audit remains unchanged",()=>{
 const base={state:"unverified" as const,found:3,summary:"Estimativa parcial",fiscal,method:"insufficient_evidence" as const};
 const difference=legacyCustomerFinal(base);
 assert.equal(difference.state,"difference");assert.equal(difference.found,3);
 assert.match(difference.summary,/indicativa.*não comprova perda/);
 assert.equal(base.state,"unverified");
 assert.equal(legacyCustomerFinal({...base,found:5}).state,"compatible");
 for(const found of [null,0,-1,101])assert.equal(legacyCustomerFinal({...base,found}).state,"unverified");
 assert.equal(legacyCustomerFinal({...base,fiscal:{...fiscal,isReversed:true}}).state,"unverified");
 assert.equal(legacyCustomerFinal({...base,fiscal:{...fiscal,cancelledUnits:1}}).state,"unverified");
});

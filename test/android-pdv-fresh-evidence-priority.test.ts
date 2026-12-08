import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {selectPdvRecoveryCandidates} from "../src/pdv-legal/sale-clip-recovery";
test("PDV backend chooses recent receipts before old recovery and keeps others FIFO",()=>{
 const route=readFileSync("app/api/agent/pdv/sale-clips/pending/route.ts","utf8");
 assert.match(route,/\.order\(pdvAndroid\|\|local\.length>0\?"requested_end_at":"requested_start_at",\{ascending:!\(pdvAndroid\|\|local\.length>0\)\}\)/);
 assert.match(route,/selectPdvRecoveryCandidates\(pending.data.filter\(isAuthorized\),pdvAndroid,sessionStarts,oldRecoveryAllowed\)/);
 assert.match(route,/!candidates.length&&pdvAndroid&&oldRecoveryAllowed/);
 assert.match(route,/recoverableUploadedMp4\(uploaded.data\)/);
 assert.match(route,/android_pdv_sale_recovery_policy/);
});
test("expired private Android evidence does not block newer jobs or delete stored media",()=>{
 const event=readFileSync("supabase/migrations/20261129231517_android_pdv_fresh_evidence_priority.sql","utf8");
 const fiscal=readFileSync("supabase/migrations/20261129231755_android_pdv_sale_recovery_policy.sql","utf8");
 assert.match(event,/req.clip_ends_at<now\(\)-interval '35 minutes'/);
 assert.match(event,/req.clip_ends_at END DESC NULLS LAST/);
 assert.match(event,/recent_claim.claimed_at>now\(\)-interval '2 minutes'/);
 assert.match(event,/NOT EXISTS\(SELECT 1 FROM storage.objects/);
 assert.match(event,/asset.status<>'ready'/);
 assert.match(fiscal,/r.requested_end_at<s.started_at/);
 assert.match(fiscal,/r.attempts>=2 AND r.error_code='video_assembly_failed'/);
 assert.match(fiscal,/NOT EXISTS\(SELECT 1 FROM storage.objects/);
 assert.match(fiscal,/FROM PUBLIC,anon,authenticated/);
 assert.doesNotMatch(event+fiscal,/DELETE\s+FROM/i);
});

test("fresh capture takes priority over historical retries, including when old recovery is allowed",()=>{
 const starts={cam:"2026-11-29T23:04:18Z"};
 const old={id:"old",camera_id:"cam",requested_end_at:"2026-11-29T22:58:16Z"};
 const old2={...old,id:"old2"};
 const current={id:"fresh",camera_id:"cam",requested_end_at:"2026-11-29T23:10:00Z"};
 assert.deepEqual(selectPdvRecoveryCandidates([old,current,old2],true,starts,false),[current]);
 assert.deepEqual(selectPdvRecoveryCandidates([old,current,old2],true,starts,true),[current]);
 assert.deepEqual(selectPdvRecoveryCandidates([old,old2],true,starts,false),[]);
 assert.deepEqual(selectPdvRecoveryCandidates([old,old2],true,starts,true),[old]);
 assert.deepEqual(selectPdvRecoveryCandidates([old,current],false,starts,false),[old,current]);
 assert.deepEqual(selectPdvRecoveryCandidates([current],true,{},false),[current]);
});

test("a fresh sale takes priority over 120 historical jobs; only one old part is admitted",()=>{
 const starts={cam:"2026-11-29T23:04:18Z"};
 const history=Array.from({length:120},(_,index)=>({
   id:`old-${index}`,camera_id:"cam",requested_end_at:"2026-11-29T22:58:16Z",
 }));
 const current={id:"new-sale",camera_id:"cam",requested_end_at:"2026-11-29T23:10:00Z"};
 for(const version of ["0.2.23-private","0.2.24-private"]){
  assert.deepEqual(selectPdvRecoveryCandidates([...history,current],true,starts,true),[current],version);
  assert.deepEqual(selectPdvRecoveryCandidates(history,true,starts,true),history.slice(0,1),version);
 }
 const route=readFileSync("app/api/agent/pdv/sale-clips/pending/route.ts","utf8");
 assert.match(route,/if\(pdvAndroid\)after\(maintainClaims\)/);
 assert.match(route,/\.eq\("status","claimed"\)\.lt\("lease_expires_at",nowIso\)/);
 const offlineRepair=readFileSync("src/pdv-legal/sale-clip-reconciliation.ts","utf8");
 assert.match(offlineRepair,/expired\(\)\.eq\("status","claimed"\)\.lt\("lease_expires_at",nowIso\)/);
});

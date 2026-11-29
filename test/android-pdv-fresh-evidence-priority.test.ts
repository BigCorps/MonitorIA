import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
test("PDV backend chooses recent receipts before old recovery and keeps others FIFO",()=>{
 const route=readFileSync("app/api/agent/pdv/sale-clips/pending/route.ts","utf8");
 assert.match(route,/ascending:!pdvAndroid/);
 assert.match(route,/const candidates=recent.length\?recent:pdvAndroid&&oldRecoveryAllowed\?eligible.slice\(0,1\):\[\]/);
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

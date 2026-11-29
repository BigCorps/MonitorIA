import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PDV_NORMAL_CLIP_ATTEMPTS,PDV_UPLOADED_CLIP_ATTEMPTS,PDV_UPLOADED_RECOVERY_WINDOW_MS,pdvClipRetryDelayMs,recoverableUploadedMp4} from "../src/pdv-legal/sale-clip-recovery";
test("bounded exponential cooldown without widening the ordinary budget",()=>{
 assert.equal(PDV_NORMAL_CLIP_ATTEMPTS,5);assert.equal(PDV_UPLOADED_CLIP_ATTEMPTS,8);
 assert.equal(PDV_UPLOADED_RECOVERY_WINDOW_MS,86_400_000);
 assert.deepEqual([1,2,3,4,5,6,7,8].map(pdvClipRetryDelayMs),[30000,60000,120000,240000,480000,600000,600000,600000]);
});
test("recovery needs plausible uploaded MP4; metadata alone never completes",()=>{
 assert.equal(recoverableUploadedMp4({size:10655221,contentType:"video/mp4"}),true);
 for(const x of [null,{size:0,contentType:"video/mp4"},{size:20000,contentType:"image/jpeg"},{size:104857601,contentType:"video/mp4"}])assert.equal(recoverableUploadedMp4(x),false);
});
test("recovery route fences normal and uploaded retry, keeps completion validation",()=>{
 const route=readFileSync("app/api/agent/pdv/sale-clips/pending/route.ts","utf8");
 const complete=readFileSync("app/api/agent/pdv/sale-clips/[requestId]/complete/route.ts","utf8");
 const sql=readFileSync("supabase/migrations/20261129210505_android_clip_queue_exhaustion_recovery.sql","utf8");
 assert.match(route,/!candidates.length&&pdvAndroid&&oldRecoveryAllowed/);
 assert.match(route,/recoverableUploadedMp4\(uploaded.data\)/);
 assert.match(route,/lt\("attempts",PDV_UPLOADED_CLIP_ATTEMPTS\)/);
 assert.match(complete,/media_not_uploaded/);
 assert.match(sql,/req.attempt_count<20/);
 assert.match(sql,/failed_assets/);
});

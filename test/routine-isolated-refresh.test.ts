import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
test("routine bootstrap isolates camera transactions, bounds work and records independent failures",()=>{
 const code=readFileSync("app/api/cron/routines/route.ts","utf8");
 assert.match(code,/list_pending_routine_refresh_v3/);
 assert.match(code,/Math.min\(fullBatch,30\)/);
 assert.match(code,/work\.slice\(i,i\+2\)/);
 assert.match(code,/refresh_camera_routine_intelligence_v2/);
 assert.match(code,/150_000/);
 assert.match(code,/status:"failed",error_code:errorCode/);
 assert.doesNotMatch(code,/rpc\("refresh_pending_routine_intelligence_v2"/);
 assert.match(code,/evaluate_all_routine_deviations_v2/);
});

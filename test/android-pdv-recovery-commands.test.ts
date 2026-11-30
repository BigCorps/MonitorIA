import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
test("Android recovery is fenced to proven PDV and operator scope",()=>{
 const hb=readFileSync("app/api/agent/heartbeat/route.ts","utf8");
 const admin=readFileSync("app/dashboard/admin/dreams-android/actions.ts","utf8");
 const sql=readFileSync("supabase/migrations/20261129163559_android_recovery_commands.sql","utf8");
 assert.match(hb,/agent.androidMode==="pdv" && agent.installationProved/);
 assert.match(hb,/body.version==="0.2.23-private"/);
 assert.match(hb,/body.version==="0.2.24-private"/);
 assert.match(hb,/\.match\(scope\)\.eq\("id",receipt.id\)\.eq\("status","delivered"\)/);
 assert.match(admin,/requireInternalOperator\(\)/);
 assert.match(admin,/androidAgentId/);
 assert.match(sql,/ENABLE ROW LEVEL SECURITY/);
 assert.match(sql,/FROM PUBLIC,anon,authenticated/);
 assert.match(sql,/CREATE UNIQUE INDEX android_recovery_one_pending_per_agent/);
});

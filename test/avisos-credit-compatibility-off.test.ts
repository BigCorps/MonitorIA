import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const m=readFileSync("supabase/migrations/20261016235200_avisos_credit_compatibility_off.sql","utf8");

test("Pesquisa IA contract changes only with original approved function identities",()=>{
 for(const name of [
  "reserve_assistant_interaction","assistant_balance_snapshot",
  "complete_assistant_interaction","release_assistant_interaction"
 ]) {
  assert.ok(m.includes("assistant_contract_drift:private."+name),name);
  assert.ok(m.toLowerCase().includes("create or replace function private."+name),name);
 }
 assert.match(m,/md5\(p\.prosrc\) in/);
 assert.match(m,/IF COALESCE\(\(SELECT delivery_enabled OR paid_enabled OR global_daily_limit<>0/);
 assert.match(m,/aviso_existing_receipts_review_required/);
 assert.match(m,/private\.aviso_credit_is_held/);
});
test("Only existing Pesquisa IA wallet is used; paid delivery remains OFF",()=>{
 assert.ok(m.includes("private.guard_aviso_credit_transition"));
 assert.ok(m.includes("public.assistant_credit_ledger"));
 assert.ok(m.includes("public.assistant_usage_events"));
 assert.doesNotMatch(m,/update private\.aviso_runtime set|insert into public\.aviso_dispatches/i);
 assert.doesNotMatch(m,/create table (?:if not exists )?(?:public|private)\.(?:new_wallet|aviso_wallet|paid_credits)/i);
 assert.doesNotMatch(m,/http_post\(|net\.http_post\(|cron\.schedule/i);
});

import test from "node:test";import assert from "node:assert/strict";import{readFileSync}from"node:fs";
const x=readFileSync("supabase/migrations/20261021100500_aviso_internal_unmetered_optin.sql","utf8");
test("only a private disabled-by-default opt-in skips commercial quota gates",()=>{
assert.match(x,/CREATE TABLE private\.aviso_internal_unmetered_orgs/);
assert.match(x,/enabled boolean NOT NULL DEFAULT false/);
assert.match(x,/REVOKE ALL ON TABLE private\.aviso_internal_unmetered_orgs/);
assert.match(x,/not private\.aviso_is_internal_unmetered\(organization_id\)/);
assert.match(x,/not private\.aviso_is_internal_unmetered\(r\.organization_id\)/);
assert.match(x,/private\.aviso_budget_valid\(uuid\)/);
assert.match(x,/private\.aviso_pilot_dispatch_guard\(\)/);
assert.doesNotMatch(x,/UPDATE private\.aviso_runtime/);
assert.doesNotMatch(x,/aviso_gateway_apply_result/);
});
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const sql=readFileSync("supabase/migrations/20261016121102_avisos_drafts_minimal_off.sql","utf8");
const workspace=readFileSync("src/avisos/rules-data.ts","utf8");
const editor=readFileSync("app/dashboard/avisos/actions.ts","utf8");
const page=readFileSync("app/dashboard/avisos/page.tsx","utf8");

test("drafts rollout never installs paid dispatch, OneSignal or financial overrides",()=>{
 assert.match(sql,/CREATE TABLE IF NOT EXISTS public\.aviso_rules/i);
 assert.match(sql,/CREATE TABLE IF NOT EXISTS public\.aviso_organization_limits/i);
 assert.match(sql,/status IN \('draft','paused'\)/i);
 assert.doesNotMatch(sql,/CREATE TABLE[^;]*(?:aviso_dispatches|aviso_outbox|aviso_push_bindings)/i);
 assert.doesNotMatch(sql,/CREATE OR REPLACE FUNCTION[^;]*(?:reserve_assistant_interaction|assistant_balance_snapshot|complete_assistant_interaction|release_assistant_interaction|expire_assistant_reservations|process_assistant_credit_expirations)/i);
 assert.doesNotMatch(sql,/\b(?:TRUNCATE|DELETE FROM|UPDATE public\.assistant_|INSERT INTO public\.assistant_)\b/i);
 assert.match(sql,/CONSTRAINT aviso_push_free/i);
 assert.match(sql,/CONSTRAINT aviso_paid_budget/i);
});

test("drafts remain organization-, MFA- and role-scoped",()=>{
 assert.match(sql,/ENABLE ROW LEVEL SECURITY/);
 assert.match(sql,/private\.has_org_role/);
 assert.match(sql,/private\.is_org_member/);
 assert.match(sql,/public\.current_session_meets_mfa_policy/);
 assert.match(sql,/aviso_rule_owner_immutable/);
 assert.match(sql,/camera_outside_organization/);
 assert.match(sql,/aviso_select_organization/);
 assert.match(sql,/auth\.sessions/);
 assert.match(sql,/GRANT UPDATE \(name,source_kind/);
 assert.doesNotMatch(sql,/GRANT (?:ALL|UPDATE(?:\s|\,)) ON public\.aviso_rules TO authenticated/i);
 assert.match(editor,/requirePushActor\(\)/);
 assert.match(editor,/MONITORIA_AVISOS_RULE_CONFIG_ENABLED !== "true"/);
});

test("draft UI degrades gracefully until dispatch tables and paid ledger go live",()=>{
 assert.match(workspace,/const ready = !rules\.error && !limits\.error && cameraListAvailable/);
 assert.match(workspace,/history:ready && !history\.error/);
 assert.doesNotMatch(workspace,/const ready = .*history\.error/);
 assert.match(page,/const canConfigure = workspace\.configurationEnabled && canManage;/);
 assert.match(page,/Nenhum aviso processado ainda/);
 assert.match(editor,/aviso_create_and_activate_self/);
 assert.match(readFileSync("supabase/migrations/20261021210000_aviso_create_and_activate_self.sql","utf8"),/p_org,v_uid,trim\(p_name\)[\s\S]*'draft'/);
});

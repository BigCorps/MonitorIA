import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const sql = readFileSync("supabase/migrations/20261016130001_avisos_push_enrollment_off.sql", "utf8");

test("Push enrollment schema is isolated from paid message dispatch and Finance", () => {
  assert.match(sql,/create table if not exists private\.aviso_runtime/);
  assert.match(sql,/create table if not exists private\.aviso_push_devices/);
  assert.match(sql,/create table if not exists public\.aviso_push_bindings/);
  assert.match(sql,/create or replace function public\.aviso_push_device\(/);
  assert.match(sql,/delivery_enabled boolean not null default false/);
  assert.match(sql,/enrollment_enabled boolean not null default false/);
  assert.match(sql,/paid_enabled boolean not null default false/);
  assert.match(sql,/global_daily_limit integer not null default 0/);
  assert.doesNotMatch(sql,/create table if not exists (?:public\.aviso_dispatches|private\.aviso_outbox|public\.aviso_recipient_consents)/);
  assert.doesNotMatch(sql,/private\.reserve_assistant_interaction|assistant_credit_purchases|assistant_credit_ledger|aviso_scan\(/);
});

test("Push server binding remains behind fresh auth, consent, immutable origin and service role", () => {
  assert.match(sql,/private\.require_monitoria_service_role\(\)/);
  assert.match(sql,/private\.user_effective_mfa_required\(p_user\)/);
  assert.match(sql,/private\.is_org_member\(organization_id\)/);
  assert.match(sql,/enable row level security/);
  assert.match(sql,/revoke all on public\.aviso_push_bindings from anon,authenticated/);
  assert.match(sql,/revoke all on function public\.aviso_push_device/);
  assert.match(sql,/grant execute on function public\.aviso_push_device[^;]*to service_role/);
  assert.match(sql,/aviso_revoke_membership_devices/);
  assert.match(sql,/p_action='revoke'/);
  assert.match(sql,/subscription_owned_elsewhere/);
  assert.match(sql,/origin='https:\/\/vip\.monitoria\.cam'/);
});

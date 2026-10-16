import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const migration=readFileSync("supabase/migrations/20261016235000_avisos_dispatch_outbox_evidence_off.sql","utf8");
const evidence=readFileSync("app/avisos/e/[id]/page.tsx","utf8");

test("durable message receipts are created only in the correct organization",()=>{
 for(const must of [
  "public.aviso_dispatches", "private.aviso_outbox", "public.aviso_rule_recipients",
  "public.aviso_evidence_receipt", "evidence_receipt_id",
  "aviso_dispatch_once", "aviso_dispatch_identity_immutable",
  "aviso_push_never_debits", "aviso_paid_accepted_reserved",
  "recipient_user_id=auth.uid()", "public.current_session_meets_mfa_policy()",
  "e.organization_id=p_org", "e.deleted_at is null", "e.expires_at>now()"
 ]) assert.ok(migration.includes(must),must);
 assert.match(migration,/grant execute on function public\.aviso_evidence_receipt\(uuid,uuid\) to authenticated/i);
 assert.match(migration,/revoke all on private\.aviso_outbox from public,anon,authenticated,service_role/i);
 assert.match(migration,/revoke all on public\.aviso_dispatches from anon,authenticated/i);
 assert.ok(evidence.includes('requirePushActor()'));
 assert.ok(evidence.includes('supabase.rpc("aviso_evidence_receipt"'));
 assert.ok(evidence.includes('if(receipt.error'));
});
test("evidence schema phase must not touch the existing financial functions or activate delivery",()=>{
 for(const name of [
  "reserve_assistant_interaction","complete_assistant_interaction",
  "release_assistant_interaction","assistant_balance_snapshot",
  "expire_assistant_reservations","process_assistant_credit_expirations"
 ]) assert.doesNotMatch(migration,new RegExp("(?:create|replace|drop)\\s+(?:or replace\\s+)?function\\s+[^;]*"+name,"i"));
 assert.doesNotMatch(migration,/update private\.aviso_runtime set|grant (?:insert|update|delete) on public\.aviso_dispatches to authenticated/i);
 assert.doesNotMatch(migration,/create (?:extension|publication)|create (?:or replace )?function public\.aviso_scan|create schedule|pg_cron|http_post|net\.http_post/i);
 assert.match(migration,/IF COALESCE\(\(SELECT delivery_enabled OR paid_enabled OR global_daily_limit<>0/);
});

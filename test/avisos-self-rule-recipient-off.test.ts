import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const sql=readFileSync("supabase/migrations/20261017011500_avisos_self_rule_recipient_optin_off.sql","utf8");
const data=readFileSync("src/avisos/rules-data.ts","utf8");
const actions=readFileSync("app/dashboard/avisos/actions.ts","utf8");
const page=readFileSync("app/dashboard/avisos/page.tsx","utf8");

test("rule recipient opt-in remains user-owned, MFA and membership guarded",()=>{
 for(const p of [
  "private.aviso_self_rule_actor","auth.uid()","auth.sessions",
  "public.current_session_meets_mfa_policy()","public.organization_members",
  "public.aviso_set_self_rule_recipient","p_rule","p_org","p_enable",
  "public.aviso_self_rule_recipients",
  "aviso_phone_channel_not_authorized",
  "c.phone_verified_at IS NOT NULL",
  "c.revoked_at IS NULL",
 ]) assert.ok(sql.includes(p),p);
 assert.match(sql,/GRANT EXECUTE ON FUNCTION public\.aviso_set_self_rule_recipient\(uuid,uuid,boolean\) TO authenticated/);
 assert.doesNotMatch(sql,/GRANT\\s+(?:SELECT|INSERT|UPDATE)\\s+ON public\\.aviso_rule_recipients/i);
 assert.doesNotMatch(sql,/cron\.schedule|net\.http_post|update private\.aviso_runtime set|create table.*wallet/i);
});
test("PostgreSQL function bodies are correctly dollar-quoted",()=>{
 const delim="$"+"$";
 assert.equal(sql.split("AS "+delim).length,6);
 assert.equal(sql.split("END "+delim+";").length,6);
 assert.ok(sql.includes("AS $aviso_body$"));
 assert.ok(sql.includes("END $aviso_body$;"));
 assert.doesNotMatch(sql,/AS \$\nBEGIN/);
 assert.doesNotMatch(sql,/END \$;/);
});
test("rule revocation/re-consent gets a durable audit without calling providers",()=>{
 assert.ok(sql.includes("private.aviso_rule_recipient_audit"));
 assert.ok(sql.includes("aviso_rule_recipient_audit_change"));
 assert.ok(sql.includes("pg_advisory_xact_lock"));
 assert.ok(sql.includes("OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL"));
 assert.ok(sql.includes("aviso_revoke_rule_recipients_on_change"));
 for(const field of ["OLD.channel","OLD.alert_code","OLD.camera_id","OLD.camera_scope"]) assert.ok(sql.includes(field),field);
 assert.match(sql,/ON CONFLICT\(rule_id,user_id\) DO UPDATE/);
 assert.ok(sql.includes("WHERE rule_id=p_rule AND organization_id=p_org AND user_id=v_user AND revoked_at IS NULL"));
});
test("UI opts in only current authenticated recipient within existing rule card",()=>{
 assert.ok(data.includes('client.rpc("aviso_self_rule_recipients",{p_org:organizationId})'));
 assert.ok(data.includes("recipientSelectionAvailable:!recipients.error"));
 assert.ok(actions.includes("await requirePushActor()"));
 assert.ok(actions.includes('supabase.rpc("aviso_set_self_rule_recipient"'));
 assert.ok(page.includes('<AvisosActionForm kind="recipient">'));
 assert.ok(page.includes("Receber este aviso nos aparelhos"));
 assert.ok(page.includes('"Recebimento autorizado · cancelar"'));
 assert.ok(!actions.includes("createAdminClient"));
});


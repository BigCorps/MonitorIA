import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const script=readFileSync("supabase/migrations/20261021190000_aviso_push_all_authorized_devices.sql","utf8");
test("Free Push fanout is selected inside the signed one-shot send permit",()=>{
 for(const required of [
  "public.aviso_begin_send(p_dispatch uuid, p_token uuid)",
  "private.aviso_revalidate(p_dispatch)",
  "b.organization_id=d.organization_id and b.user_id=d.recipient_user_id",
  "b.origin=origin and b.app_id=app",
  "b.revoked_at is null and b.expires_at>clock_timestamp()",
  "pd.revoked_at is null and pd.expires_at>clock_timestamp()",
  "pd.app_id=b.app_id and pd.generation=b.generation",
  "ss.id=pd.session_id and ss.user_id=pd.user_id",
  "private.user_effective_mfa_required",
  "cardinality(push_destinations)>2000",
  "destination=any(push_destinations)",
  "jsonb_build_object('pushDestinations',to_jsonb(push_destinations))",
  "md5(p.prosrc)"
 ])assert.ok(script.includes(required),required);
});
test("Paid channel provider and credit paths remain unchanged",()=>{
 assert.match(script,/if d\.channel='push' then/);
 assert.match(script,/else\s+select phone_e164 into destination from public\.aviso_recipient_consents/);
 assert.match(script,/case when d\.channel='push' then jsonb_build_object\('pushDestinations'/);
 assert.doesNotMatch(script,/update (?:public\.aviso_dispatches|public\.assistant_usage_events|public\.assistant_credit_ledger|private\.aviso_runtime)/i);
 assert.doesNotMatch(script,/insert into|http_post\(|net\.http_post\(|cron\.schedule/i);
 assert.match(script,/BEGIN;[\s\S]*COMMIT;/);
});

import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const migration=readFileSync("supabase/migrations/20261016235500_avisos_phone_otp_verified_consent_off.sql","utf8");
const server=readFileSync("src/avisos/phone-enrollment.ts","utf8");
const route=readFileSync("app/api/avisos/phone/route.ts","utf8");
const ui=readFileSync("app/dashboard/avisos/phone-panel.tsx","utf8");
const page=readFileSync("app/dashboard/avisos/page.tsx","utf8");

test("phone verification is never a browser-side provider call or implied consent",()=>{
 assert.ok(page.includes("<AvisosPhonePanel/>"));
 assert.ok(ui.includes("Autorizo avisos por SMS"));
 assert.ok(ui.includes("Autorizo avisos por WhatsApp"));
 assert.ok(ui.includes('(!sms&&!whatsapp)'));
 assert.ok(ui.includes('action:"verify"'));
 assert.ok(ui.includes('action:"revoke"'));
 assert.ok(!ui.includes("gateway.apibrasil.io"));
 assert.ok(!route.includes("createAdminClient"));
 assert.ok(route.includes("requirePushActor(request)"));
 assert.ok(route.includes("same_origin_required"));
 assert.ok(route.includes('z.literal("start")'));
 assert.ok(route.includes('z.literal("verify")'));
 assert.ok(route.includes('z.literal("revoke")'));
});
test("the SMS code is hashed before database write, user-scoped and single attempt",()=>{
 for(const part of ["createHmac","randomInt(100000,1000000)","randomUUID()",
 "p_digest:digest(id,code)","p_digest:digest(challengeId,code)",
 "AbortSignal.timeout(12000)","homolog:false",
 "MONITORIA_AVISOS_OTP_SECRET","MONITORIA_AVISOS_PHONE_ENROLLMENT_ENABLED"])assert.ok(server.includes(part),part);
 assert.ok(server.indexOf('admin.rpc("aviso_phone_begin"')<server.indexOf('fetch("https://gateway.apibrasil.io'));
 assert.ok(!server.includes("console.log"));
 assert.ok(!server.includes("console.error"));
 assert.ok(server.includes("phone_verified_at"));
});
test("SQL challenges expire, rate-limit, verify once and revoke independently",()=>{
 for(const part of ["private.aviso_phone_challenges","ENABLE ROW LEVEL SECURITY","REVOKE ALL ON private.aviso_phone_challenges",
 "private.require_monitoria_service_role","aviso_phone_rate_limited",
 "interval '10 minutes'","interval '20 minutes'","interval '60 seconds'",
 "v.verified_at IS NOT NULL","v.attempts>=5",
 "p_digest","clock_timestamp()","revoked_at=clock_timestamp()",
 "aviso_phone_verify","aviso_phone_revoke","aviso_phone_begin"])assert.ok(migration.includes(part),part);
 assert.match(migration,/GRANT EXECUTE ON FUNCTION public\.aviso_phone_verify\(uuid,uuid,uuid,text\) TO service_role/);
 assert.match(migration,/GRANT EXECUTE ON FUNCTION public\.aviso_phone_revoke\(uuid,uuid,text\) TO service_role/);
 assert.doesNotMatch(migration,/update private\.aviso_runtime set|create table .*wallet|cron\.schedule|net\.http_post/i);
});

test("one number per login and repeat enrollment hidden after both authorizations",()=>{
 const guard=readFileSync("supabase/migrations/20261017001000_avisos_phone_single_number_per_login_off.sql","utf8");
 for(const clause of ["CREATE TRIGGER aviso_phone_one_number_per_login",
 "NEW.user_id", "existing.phone_e164 <> NEW.phone_e164",
 "pg_advisory_xact_lock","existing.revoked_at IS NULL"])assert.ok(guard.includes(clause),clause);
 assert.ok(ui.includes("!fullyAuthorized?<form"),"approved phone must not show OTP form");
 assert.match(ui,/const fullyAuthorized=\(!showSms\|\|authorizedSms\)&&\(!showWhatsapp\|\|authorizedWhatsapp\)/);
 assert.match(ui,/available&&!challengeId&&!fullyAuthorized\?<form/);
 assert.match(ui,/if\(busy\|\|!available\|\|fullyAuthorized\|\|/);
 assert.ok(server.includes('throw Error("phone_already_registered")'));
 assert.ok(server.includes('throw Error("phone_already_authorized")'));
 assert.ok(route.includes('error:"phone_already_registered"'));
 assert.doesNotMatch(guard,/update private\.aviso_runtime set|cron\.schedule|reserve_assistant_interaction/i);
});

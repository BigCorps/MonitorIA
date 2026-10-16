import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration=readFileSync("supabase/migrations/20261016193500_avisos_consent_registry_off.sql","utf8");
test("consent registry accepts only verified, channel-specific E.164 authorizations",()=>{
 assert.match(migration,/CREATE TABLE IF NOT EXISTS public\.aviso_recipient_consents/i);
 assert.match(migration,/CHECK \(channel IN \('sms','whatsapp'\)\)/);
 assert.match(migration,/phone_verified_at timestamptz NOT NULL/);
 assert.match(migration,/consented_at timestamptz NOT NULL/);
 assert.match(migration,/UNIQUE \(organization_id,user_id,channel,phone_e164\)/);
 assert.match(migration,/aviso_consent_identity_immutable/);
 assert.match(migration,/aviso_consent_outside_organization/);
});
test("consents cannot be read or inserted by a browser and must not enable delivery",()=>{
 assert.match(migration,/ENABLE ROW LEVEL SECURITY/);
 assert.match(migration,/REVOKE ALL ON public\.aviso_recipient_consents FROM PUBLIC,anon,authenticated/);
 assert.match(migration,/GRANT SELECT,INSERT,UPDATE ON public\.aviso_recipient_consents TO service_role/);
 assert.doesNotMatch(migration,/GRANT .+ ON public\.aviso_recipient_consents TO authenticated/i);
 assert.doesNotMatch(migration,/update private\.aviso_runtime|MONITORIA_PROVIDER_DISPATCH_APPROVED|paid_enabled\s*=\s*true|delivery_enabled\s*=\s*true/i);
 assert.doesNotMatch(migration,/reserve_assistant_interaction|complete_assistant_interaction|release_assistant_interaction|expire_assistant_reservations/i);
});

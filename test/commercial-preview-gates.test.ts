import assert from "node:assert/strict";
import test from "node:test";
import { commercialPreviewEnabled, partnerPreviewEnabled, partnerPreviewWritesEnabled } from "../src/billing/commercial-preview-gates";

test("commercial and partner candidates cannot activate in production even with flags", () => {
  const flags = { MONITORIA_COMMERCIAL_PREVIEW_ENABLED: "1", MONITORIA_PARTNER_PREVIEW_ENABLED: "1" };
  assert.equal(commercialPreviewEnabled({ ...flags, VERCEL_ENV: "production" }), false);
  assert.equal(partnerPreviewEnabled({ ...flags, VERCEL_ENV: "production" }), false);
  assert.equal(commercialPreviewEnabled({ ...flags, VERCEL_ENV: "preview" }), true);
  assert.equal(partnerPreviewEnabled({ ...flags, VERCEL_ENV: "preview" }), true);
  assert.equal(commercialPreviewEnabled({}), false);
});

test("partner preview writes fail closed and reject known production projects", () => {
  const base = { VERCEL_ENV: "preview", MONITORIA_PARTNER_PREVIEW_ENABLED: "1", MONITORIA_PARTNER_PREVIEW_WRITES_ENABLED: "1" };
  const origin = "https://isolatedtest.supabase.co";
  assert.equal(partnerPreviewWritesEnabled(base), false);
  assert.equal(partnerPreviewWritesEnabled({ ...base, MONITORIA_PARTNER_HUB_URL: origin }), false);
  assert.equal(partnerPreviewWritesEnabled({ ...base, MONITORIA_PARTNER_HUB_URL: origin, MONITORIA_PARTNER_PREVIEW_ISOLATED_ORIGIN: origin }), true);
  for (const project of ["qyonozbroekuqlotqcbm","xwejfayeackbrilipgrj"]) {
    const production = "https://" + project + ".supabase.co";
    assert.equal(partnerPreviewWritesEnabled({ ...base, MONITORIA_PARTNER_HUB_URL: production, MONITORIA_PARTNER_PREVIEW_ISOLATED_ORIGIN: production }), false);
  }
});

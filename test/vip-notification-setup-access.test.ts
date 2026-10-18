import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { notificationSetupAllowed } from "../src/vip/notification-setup-access";
const now = Date.parse("2026-10-18T22:00:00Z");
const grant = { mode: "notifications_only", issuedAt: new Date(now).toISOString(), expiresAt: "2026-10-21T12:00:00Z" };
test("temporary setup allows exactly Avisos until expiry without granting general dashboard", () => {
  assert.equal(notificationSetupAllowed("/dashboard/avisos", grant, now), true);
  for (const path of ["/dashboard", "/dashboard/cameras", "/dashboard/avisos/other", "/dashboard/avisos?grant=true", ""]) assert.equal(notificationSetupAllowed(path, grant, now), false);
  assert.equal(notificationSetupAllowed("/dashboard/avisos", grant, Date.parse(grant.expiresAt)), false);
  for (const value of [null, [], {}, {...grant, mode:"paid"}, {...grant, issuedAt:"invalid"}, {...grant, issuedAt:new Date(now+1).toISOString()}, {...grant, expiresAt:new Date(now+73*3600000).toISOString()}]) assert.equal(notificationSetupAllowed("/dashboard/avisos", value, now), false);
});
test("layout reads service-only same-project metadata and retains normal authentication", () => {
  const layout=readFileSync("app/dashboard/layout.tsx","utf8");
  assert.ok(layout.includes('.eq("id", vipProject.id).eq("organization_id", currentOrganizationId)'));
  assert.ok(layout.includes('.eq("status", "payment_pending").maybeSingle()'));
  assert.ok(layout.includes('if (!notificationSetup) redirect("/vip/onboarding")'));
  assert.ok(layout.includes('supabase.auth.getClaims()'));
  assert.ok(layout.includes('mfaRequired'));
});

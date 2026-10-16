import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);

test("real auth adapter validates user/MFA and RLS-scoped organization; user metadata cannot authorize", async () => {
  const { build } = require("esbuild");
  const output = resolve("work/avisos-auth-" + process.pid);
  await mkdir(output, { recursive: true });
  const fixture = resolve("test/fixtures/avisos-auth.ts");
  await build({ entryPoints: ["src/avisos/push-auth.ts"], outfile: output + "/auth.mjs", bundle: true, platform: "node", format: "esm", packages: "external",
    plugins: [{ name: "synthetic-auth", setup(builder: any) {
      builder.onResolve({ filter: /lib\/(supabase\/server|dashboard-data)$/ }, () => ({ path: fixture }));
    } }] });
  const api = await import(pathToFileURL(output + "/auth.mjs").href);
  const state: any = (globalThis as any).__avisosAuth = {
    user: { data: { user: { id: "verified-user", user_metadata: { organization_id: "forged-tenant", role: "owner", mfa_required: false } } }, error: null },
    settings: { data: { effective_mfa_required: true }, error: null },
    assurance: { data: { currentLevel: "aal1" }, error: null },
    memberships: { data: [{ organization_id: "rls-authorized-org" }], error: null }, lookups: [], columns: [], filters: [], limits: [],
  };
  try {
    await assert.rejects(() => api.requirePushActor(), /mfa_required/);
    assert.deepEqual(state.lookups, []);
    state.assurance.data.currentLevel = "aal2";
    assert.deepEqual(await api.requirePushActor(), { userId: "verified-user", organizationId: "rls-authorized-org", sessionId:"11111111-1111-4111-8111-111111111111" });
    assert.deepEqual(state.lookups, ["organization_members"]);
    assert.deepEqual(state.columns, ["organization_id"]);
    assert.deepEqual(state.filters, [["user_id", "verified-user"]]);
    assert.deepEqual(state.limits, [101]);
    state.memberships.data.push({ organization_id: "second-authorized-org" });
    await assert.rejects(() => api.requirePushActor(), /active_organization_required/);
    state.memberships.data=[{organization_id:"11111111-1111-4111-8111-111111111111"},{organization_id:"22222222-2222-4222-8222-222222222222"}];
    state.activeOrganization="22222222-2222-4222-8222-222222222222";
    assert.equal((await api.requirePushActor()).organizationId,state.activeOrganization);
    await assert.rejects(()=>api.requirePushActor(new Request("https://monitoria.cam/api/avisos/push",{headers:{"x-monitoria-organization":"33333333-3333-4333-8333-333333333333"}})),/active_organization_invalid/);
    state.memberships = { data: null, error: { code: "rls-unavailable" } };
    await assert.rejects(() => api.requirePushActor(), /organization_unavailable/);
    state.memberships = { data: [], error: null };
    await assert.rejects(() => api.requirePushActor(), /organization_required/);
    state.settings.error = { code: "synthetic-unavailable" };
    await assert.rejects(() => api.requirePushActor(), /auth_unavailable/);
    state.user = { data: { user: null }, error: null };
    await assert.rejects(() => api.requirePushActor(), /authentication_required/);
  } finally { delete (globalThis as any).__avisosAuth; }
});
test("future evidence receipt route is authenticated and fail-closed without exposing events or storage", async () => {
  const page = await readFile("app/avisos/e/[id]/page.tsx", "utf8");
  assert.ok(page.indexOf("await requirePushActor()") < page.lastIndexOf("notFound()"));
  assert.doesNotMatch(page, /\.from\(|createSignedUrl|\.storage\.|service.role|createAdminClient/);
  assert.match(page,/aviso_evidence_receipt/);
  assert.match(page, /mfa_required/); assert.match(page, /organization_required/);
  const sidebar = await readFile("app/dashboard/dashboard-sidebar-client.tsx", "utf8");
  assert.ok(sidebar.indexOf('id: "avisos"') < sidebar.indexOf('id: "integrations"'));
  const guard = await readFile("src/components/avisos/push-session-guard.tsx", "utf8");
  assert.match(guard, /document\.addEventListener\("submit", signout, true\)/);
  assert.match(sidebar, /action="\/auth\/signout"/);
  const proxy = await readFile("proxy.ts", "utf8");
  assert.ok(proxy.indexOf('pathname === "/onesignal/OneSignalSDKWorker.js"') < proxy.lastIndexOf("return updateSession(request)"));
  const worker = await readFile("public/onesignal/OneSignalSDKWorker.js", "utf8");
  assert.match(worker, /https:\/\/cdn.onesignal.com\/sdks\/web\/v16\/OneSignalSDK\.sw\.js/);
  assert.doesNotMatch(worker, /skipWaiting|unregister|supabase|camera|fetch\(/i);
  const config = await readFile("next.config.ts", "utf8");
  assert.match(config, /Service-Worker-Allowed.*?\/onesignal\//);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  resolveIntegrationWindowsInstaller,
  INTEGRATION_WINDOWS_INSTALLER_URL,
  INTEGRATION_ANDROID_APK_URL,
  integrationAndroidInstallerUrl,
  type IntegrationInstallerDependencies,
} from "../src/lib/integration-installer-policy";

function setup(overrides: Partial<IntegrationInstallerDependencies> = {}) {
  const reads: string[] = [];
  const deps: IntegrationInstallerDependencies = {
    async getUser() { return { id: "member" }; },
    async getOrganization(userId) { assert.equal(userId, "member"); return { id: "selected-org" }; },
    async hasMembership(userId, organizationId) {
      assert.equal(userId, "member"); assert.equal(organizationId, "selected-org"); return true;
    },
    async getConnection(organizationId) { reads.push(organizationId); return { id: "configured", status: "paused" }; },
    ...overrides,
  };
  return { deps, reads };
}

test("only the authenticated selected organization's configured connection receives the pilot", async () => {
  const { deps, reads } = setup();
  assert.deepEqual(await resolveIntegrationWindowsInstaller(deps), {
    status: "available", url: INTEGRATION_WINDOWS_INSTALLER_URL,
  });
  assert.deepEqual(reads, ["selected-org"]);
  const target = new URL(INTEGRATION_WINDOWS_INSTALLER_URL);
  assert.equal(target.protocol, "https:"); assert.equal(target.hostname, "github.com");
  assert.match(target.pathname, /^\/BigCorps\/MonitorIA-Downloads\/releases\/download\/pdv-pilot-b0136683ea9b-40868863727\/MonitorIA-PDV-Pilot-1\.0\.6-b0136683ea9b\.exe$/);
});

test("anonymous users, absent organization and foreign membership never reach the privileged read", async () => {
  for (const overrides of [
    { getUser: async () => null },
    { getOrganization: async () => null },
    { hasMembership: async () => false },
  ]) {
    const { deps, reads } = setup(overrides);
    assert.notEqual((await resolveIntegrationWindowsInstaller(deps)).status, "available");
    assert.deepEqual(reads, []);
  }
});

test("missing, disabled and malformed connections cannot expose the offer", async () => {
  for (const connection of [null, { id: "connection", status: "disabled" },
    { id: "", status: "paused" }, { id: "connection", status: "revoked" }]) {
    const { deps } = setup({ getConnection: async () => connection });
    assert.equal((await resolveIntegrationWindowsInstaller(deps)).status, "integration_required");
  }
});

test("database and selection failures fail closed without copying error details", async () => {
  for (const field of ["getOrganization", "hasMembership", "getConnection"] as const) {
    const { deps } = setup({ [field]: async () => { throw new Error("private-secret-database-details"); } });
    assert.deepEqual(await resolveIntegrationWindowsInstaller(deps), { status: "unavailable" });
  }
});

test("download route rechecks scope and never uses query-supplied targets or shared cache", () => {
  const route = readFileSync("app/api/installer/integration/windows/route.ts", "utf8");
  assert.match(route, /await getIntegrationWindowsInstaller\(\)/);
  assert.match(route, /private, no-store/); assert.match(route, /Vary: "Cookie"/);
  assert.doesNotMatch(route, /searchParams|request\.url|releases\/latest|fetch\(/);
  const adapter = readFileSync("src/lib/integration-installer.ts", "utf8");
  assert.match(adapter, /\.select\("id,status"\)\.eq\("organization_id", organizationId\)/);
  assert.doesNotMatch(adapter, /credential_ciphertext|authorization_reference/);
});


test("Android preview uses the same server authorization and a pinned APK target", () => {
  const route = readFileSync("app/api/installer/integration/android/route.ts", "utf8");
  assert.match(route, /await getIntegrationWindowsInstaller\(\)/);
  assert.match(route, /result.status === "available"/);
  assert.match(route, /NextResponse.redirect\(integrationAndroidInstallerUrl\(\),/);
  assert.match(route, /private, no-store/);
  assert.match(route, /Vary: "Cookie"/);
  assert.doesNotMatch(route, /searchParams|request\.url|releases\/latest|fetch\(/);
  assert.equal(integrationAndroidInstallerUrl(), INTEGRATION_ANDROID_APK_URL);
  assert.equal(INTEGRATION_ANDROID_APK_URL,
    "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/android-preview-c37ddd359b60-44767619565/MonitorIA-Android-Preview-0.2.11-private-c37ddd359b60.apk");
});


test("download de integração aparece em Integrações, mas não na visão geral", () => {
  const overview = readFileSync("app/dashboard/page.tsx", "utf8");
  const integrations = readFileSync("app/dashboard/integrations/page.tsx", "utf8");
  assert.doesNotMatch(overview, /IntegrationInstallerBanner/);
  assert.match(integrations, /<IntegrationInstallerBanner\s*\/>/);
});

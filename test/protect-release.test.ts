import assert from "node:assert/strict";
import test from "node:test";
import { protectAlertAllowed, protectAlertOrganization, sendProtectNotification } from "../src/protect/alerts";
import { protectInstallationEnabled } from "../src/protect/installation";
import { protectPixAllowed, protectPixOrganization } from "../src/protect/payments";
import { protectCommercialEnabled, protectInstaller, protectReleaseAccountAllowed, protectReleaseEmailAllowed, protectReleaseOrg } from "../src/protect/release";

const organization = "10000000-0000-4000-8000-000000000001";
const release = {
  VERCEL_ENV: "production",
  MONITORIA_PROTECT_RELEASE_ENABLED: "true",
  MONITORIA_PROTECT_SIGNED_DOWNLOAD_READY: "true",
  MONITORIA_PROTECT_RELEASE_ORG: organization,
  MONITORIA_PROTECT_RELEASE_SIGNUP_EMAIL: "owner@example.test",
  MONITORIA_PROTECT_INSTALLATION_ENABLED: "true",
  MONITORIA_PROTECT_PIX_RELEASE_ENABLED: "true",
  MONITORIA_PROTECT_ALERTS_RELEASE_ENABLED: "true",
};

test("Protect release requires the approved download and fences the admission, Pix and alert scopes", () => {
  const gated = { ...release, MONITORIA_PROTECT_SIGNED_DOWNLOAD_READY: undefined };
  assert.equal(protectCommercialEnabled(gated), false);
  assert.equal(protectInstallationEnabled(gated), false);
  assert.equal(protectPixOrganization(gated), null);
  assert.equal(protectAlertOrganization(gated), null);
  assert.equal(protectReleaseEmailAllowed("owner@example.test", gated), false);

  assert.equal(protectCommercialEnabled(release), true);
  assert.equal(protectInstallationEnabled(release), true);
  assert.equal(protectReleaseOrg(release), organization);
  assert.equal(protectPixOrganization(release), organization);
  assert.equal(protectAlertOrganization(release), organization);
  assert.equal(protectReleaseEmailAllowed("Owner@Example.test", release), true);
  assert.equal(protectReleaseEmailAllowed("someone-else@example.test", release), false);
  assert.equal(protectPixOrganization({ ...release, MONITORIA_PROTECT_RELEASE_ORG: "invalid" }), null);
  assert.equal(protectAlertOrganization({ ...release, MONITORIA_PROTECT_ALERTS_RELEASE_ENABLED: undefined }), null);
  assert.equal(protectCommercialEnabled({ ...release, VERCEL_ENV: "preview" }), false);
  assert.match(protectInstaller.url, /\/releases\/download\/protect-windows-1\.0\.3-homologacao\/MonitorIA-Protect-1\.0\.3-Setup\.exe$/);
  assert.equal(protectInstaller.sha256, "b365030d904c58f5c201a897dfd93318c2c9b23b0c3e71440d87021f93bd6490");
});

test("general availability admits additional tenants only after a separate production approval", () => {
  const other = "10000000-0000-4000-8000-000000000010";
  const general = { ...release, MONITORIA_PROTECT_GENERAL_AVAILABILITY_ENABLED: "true" };
  assert.equal(protectReleaseAccountAllowed(other, release), false);
  assert.equal(protectPixAllowed(other, release), false);
  assert.equal(protectAlertAllowed(other, release), false);
  assert.equal(protectReleaseAccountAllowed(other, general), true);
  assert.equal(protectPixAllowed(other, general), true);
  assert.equal(protectAlertAllowed(other, general), true);
  assert.equal(protectReleaseEmailAllowed("new@example.test", general), true);
  assert.equal(protectPixAllowed(other, { ...general, MONITORIA_PROTECT_PIX_RELEASE_ENABLED: undefined }), false);
  assert.equal(protectAlertAllowed(other, { ...general, MONITORIA_PROTECT_ALERTS_RELEASE_ENABLED: undefined }), false);
});

test("Protect production push links use the verified app origin", async () => {
  const app = "6857c8d2-8ed4-407c-962c-5ed295cebddd";
  const subscription = "10000000-0000-4000-8000-000000000002";
  const receipt = "10000000-0000-4000-8000-000000000003";
  const notification = {
    id: organization, channel: "push", kind: "test", site: "Loja", device: null, phone: null, occurrence: null,
    push: [{ origin: "https://vip.monitoria.cam", app_id: app, subscription_id: subscription }],
  };
  const outcome = await sendProtectNotification(notification, {
    ...release, MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED: "true", ONESIGNAL_VIP_REST_API_KEY: "fixture",
  }, async (_url, request) => {
    const body = JSON.parse(String(request?.body));
    assert.deepEqual(body.include_subscription_ids, [subscription]);
    assert.equal(body.web_url, "https://vip.monitoria.cam/protect/central#avisos-protect");
    return Response.json({ id: receipt });
  });
  assert.deepEqual(outcome, { state: "accepted", receipt });
});

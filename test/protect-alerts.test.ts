import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { protectAlertPreviewOrg, protectMessage, protectReadyChannels, sendProtectNotification } from "../src/protect/alerts";

const org = randomUUID();
const permit = { id: randomUUID(), channel: "sms", kind: "absent", site: "Loja", device: "Caixa", phone: "5511999999999", push: null, occurrence: randomUUID() };

test("Protect preview worker is confined to its configured test organization", () => {
  assert.equal(protectAlertPreviewOrg({ VERCEL_ENV: "preview", MONITORIA_PROTECT_ALERTS_PREVIEW: "true" }), null);
  assert.equal(protectAlertPreviewOrg({ VERCEL_ENV: "production", MONITORIA_PROTECT_ALERTS_PREVIEW: "true", MONITORIA_PROTECT_ALERTS_PREVIEW_ORG: org }), null);
  assert.equal(protectAlertPreviewOrg({ VERCEL_ENV: "preview", MONITORIA_PROTECT_ALERTS_PREVIEW: "true", MONITORIA_PROTECT_ALERTS_PREVIEW_ORG: org }), org);
});

test("Protect paid channels require approval and distinguish acceptance from an ambiguous response", async () => {
  let calls = 0;
  const send: typeof fetch = async (_url, request) => {
    calls++;
    const data = JSON.parse(String(request?.body));
    assert.equal(data.number, permit.phone);
    assert.match(data.message, /Caixa deixou de ser detectado/);
    return Response.json({ error: false, data: { id: "fixture-id" } });
  };
  assert.equal((await sendProtectNotification(permit, {}, send)).state, "rejected");
  assert.equal((await sendProtectNotification({ ...permit, channel: "whatsapp" }, { MONITORIA_PROTECT_PAID_PREVIEW_APPROVED: "true" }, send)).state, "rejected");
  assert.equal(calls, 0);
  const env = { MONITORIA_PROTECT_PAID_PREVIEW_APPROVED: "true", APIBRASIL_API_TOKEN: "fixture" };
  assert.equal((await sendProtectNotification(permit, env, send)).state, "accepted");
  assert.equal((await sendProtectNotification(permit, env, async () => Response.json({ ok: true }))).state, "unknown");
  assert.equal(calls, 1);
  assert.match(protectMessage({ ...permit, kind: "absent", site: "Loja\nNova" }).body, /Loja Nova/);
});

test("Protect targets only verified OneSignal IDs and requires a Meta message receipt", async () => {
  const app = "1cb0d906-83af-45b4-9763-38e4cc01cf4e";
  const subscription = randomUUID();
  const receipt = randomUUID();
  const push = { ...permit, channel: "push", phone: null, push: [
    { origin: "https://monitoria.cam", app_id: app, subscription_id: subscription },
  ] };
  const confirmPush: typeof fetch = async (url, request) => {
    assert.equal(url, "https://api.onesignal.com/notifications");
    const body = JSON.parse(String(request?.body));
    assert.deepEqual(body.include_subscription_ids, [subscription]);
    assert.equal(body.app_id, app);
    assert.match(body.web_url, /^https:\/\/monitoria-protect-qa-ithiels-projects\.vercel\.app\/protect\/central\?event=/);
    return Response.json({ id: receipt });
  };
  const key = { MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED: "true", ONESIGNAL_STANDARD_REST_API_KEY: "fixture" };
  assert.equal((await sendProtectNotification(push, key, confirmPush)).state, "rejected");
  assert.deepEqual(await sendProtectNotification(push, { ...key,
    MONITORIA_PROTECT_ALERTS_PREVIEW_URL: "https://monitoria-protect-qa-ithiels-projects.vercel.app" }, confirmPush),
    { state: "accepted", receipt });

  const confirmWhatsapp: typeof fetch = async (url, request) => {
    assert.equal(url, "https://graph.facebook.com/v22.0/123/messages");
    const body = JSON.parse(String(request?.body));
    assert.equal(body.template.name, "monitoria_protect_aviso_v1");
    assert.equal(body.to, permit.phone);
    return Response.json({ messages: [{ id: "wamid.test" }] });
  };
  const meta = { MONITORIA_PROTECT_PAID_PREVIEW_APPROVED: "true", MONITORIA_PROTECT_WHATSAPP_TEMPLATE_APPROVED: "true",
    WHATSAPP_CLOUD_PHONE_NUMBER_ID: "123", WHATSAPP_CLOUD_API_TOKEN: "fixture" };
  assert.deepEqual(await sendProtectNotification({ ...permit, channel: "whatsapp" }, meta, confirmWhatsapp), { state: "accepted", receipt: "wamid.test" });
});

test("Protect WhatsApp requires both credentials and approval, and tolerates copied whitespace", () => {
  const env = { MONITORIA_PROTECT_PAID_RELEASE_APPROVED: "true", VERCEL_ENV: "production", MONITORIA_PROTECT_WHATSAPP_TEMPLATE_APPROVED: "true" };
  assert.equal(protectReadyChannels(env).includes("whatsapp"), false);
  assert.equal(protectReadyChannels({ ...env, WHATSAPP_CLOUD_PHONE_NUMBER_ID: "123", WHATSAPP_CLOUD_API_TOKEN: " " }).includes("whatsapp"), false);
  assert.equal(protectReadyChannels({ ...env, WHATSAPP_CLOUD_PHONE_NUMBER_ID: " 123\n", WHATSAPP_CLOUD_API_TOKEN: " fixture " }).includes("whatsapp"), true);
});

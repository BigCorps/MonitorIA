import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { monitoriaResultSignature } from "../src/avisos/gateway-result-contract";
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

  const secret = "s".repeat(40);
  const confirmWhatsapp: typeof fetch = async (url, request) => {
    assert.equal(url, "https://www.minhai.app/api/internal/monitoria-protect-whatsapp");
    const raw = String(request?.body), body = JSON.parse(raw);
    assert.deepEqual(body, {version:"monitoria.protect.whatsapp.v1",messageId:permit.id,organizationId:org,channel:"whatsapp"});
    const proof = JSON.stringify({version:"monitoria.aviso.result.v1",messageId:permit.id,organizationId:org,
      requestDigest:createHash("sha256").update(raw).digest("hex"),channel:"whatsapp",state:"accepted",revision:2,
      providerMessageId:"wamid.test",reasonCode:null,duplicate:false});
    const at = String(Math.floor(Date.now()/1000));
    return new Response(proof,{headers:{"x-monitoria-result-timestamp":at,"x-monitoria-result-signature":monitoriaResultSignature(secret,at,permit.id,proof)}});
  };
  const meta = { MONITORIA_PROTECT_PAID_PREVIEW_APPROVED: "true", MONITORIA_PROTECT_WHATSAPP_TEMPLATE_APPROVED: "true",
    MONITORIA_NOTIFICATIONS_HMAC_SECRET: secret };
  assert.deepEqual(await sendProtectNotification({ ...permit, organization_id:org, channel: "whatsapp" }, meta, confirmWhatsapp), { state: "accepted", receipt: "wamid.test" });
  let posts=0;
  const noProof:typeof fetch=async()=>{posts++;return Response.json({ok:true})};
  assert.equal((await sendProtectNotification({...permit,organization_id:org,channel:"whatsapp"},meta,noProof)).state,"unknown");
  assert.equal(posts,2); // one send, one read-only result query

});

test("Protect WhatsApp requires approved template and shared gateway signature", () => {
  const env = { MONITORIA_PROTECT_PAID_RELEASE_APPROVED: "true", VERCEL_ENV: "production", MONITORIA_PROTECT_WHATSAPP_TEMPLATE_APPROVED: "true" };
  assert.equal(protectReadyChannels(env).includes("whatsapp"), false);
  assert.equal(protectReadyChannels({ ...env, WHATSAPP_CLOUD_PHONE_NUMBER_ID: "123", WHATSAPP_CLOUD_API_TOKEN: "fixture" }).includes("whatsapp"), false);
  assert.equal(protectReadyChannels({ ...env, MONITORIA_NOTIFICATIONS_HMAC_SECRET: "s".repeat(40) }).includes("whatsapp"), true);
});

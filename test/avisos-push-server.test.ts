import test from "node:test";
import assert from "node:assert/strict";
import { createPushHandlers as buildPushHandlers, pushExternalId, PushAccessError, PUSH_DEVICE_COOKIE } from "../src/avisos/push-server";
import { pushAppForOrigin, pushInitOptions, AVISOS_DELIVERY_ENABLED } from "../src/avisos/push-config";
import { FutureAvisoChannelSchema } from "../src/avisos/channel-contract";

const syntheticStore = { call: async (action: string) => action === "status" ? {enrollmentEnabled:true} : action === "confirm" ? {persisted:true} : action === "revoke" ? {revoked:true} : {generation:1,expiresAt:"2026-11-15T00:00:00Z"} };
const createPushHandlers = (deps: Parameters<typeof buildPushHandlers>[0]) => buildPushHandlers({store:syntheticStore,...deps});

const main = "https://monitoria.cam", vip = "https://vip.monitoria.cam";
const nonce = "11111111-1111-4111-8111-111111111111", subscriptionId = "22222222-2222-4222-8222-222222222222";
const actor = { userId: "synthetic-user-a", organizationId: "synthetic-org-a" };
const env = { MONITORIA_WEB_PUSH_ENROLLMENT_ENABLED: "true", MONITORIA_PUSH_IDENTITY_SECRET: "synthetic-only-identity-seed-32-characters",
  ONESIGNAL_STANDARD_REST_API_KEY: "synthetic-standard-no-network", ONESIGNAL_VIP_REST_API_KEY: "synthetic-vip-no-network" };
function post(origin: string, body: unknown, cookie = true, headerOrigin = origin) {
  return new Request(origin + "/api/avisos/push", { method: "POST", headers: { origin: headerOrigin, "content-type": "application/json",
    ...(cookie ? { cookie: PUSH_DEVICE_COOKIE + "=" + nonce } : {}) }, body: JSON.stringify(typeof body === "object" && body && "action" in body && body.action === "confirm" ? {generation:1,...body} : body) });
}
test("exact HTTPS origin chooses public app independently of any plan", () => {
  assert.equal(pushAppForOrigin(main)?.appId, "1cb0d906-83af-45b4-9763-38e4cc01cf4e");
  assert.equal(pushAppForOrigin(vip)?.appId, "6857c8d2-8ed4-407c-962c-5ed295cebddd");
  for (const origin of ["http://monitoria.cam", "https://monitoria.cam:444", "https://monitoria.cam.evil.invalid", "https://www.monitoria.cam", "https://preview.vercel.app", "https://monitoria.cam/path"]) assert.equal(pushAppForOrigin(origin), null);
  const options = pushInitOptions(pushAppForOrigin(vip)!);
  assert.equal(options.serviceWorkerParam.scope, "/onesignal/");
  assert.equal(options.serviceWorkerPath, "onesignal/OneSignalSDKWorker.js");
  assert.equal(options.notifyButton.enable, false); assert.equal(options.welcomeNotification.disable, true);
  assert.equal(options.promptOptions.slidedown.prompts[0].autoPrompt, false);
  assert.equal(options.serviceWorkerOverrideForTypical, true);
  assert.equal(options.autoResubscribe, true); assert.equal(options.requiresUserPrivacyConsent, true); assert.equal(AVISOS_DELIVERY_ENABLED, false);
});
test("alias changes across user, organization, device and app; never embeds tenant identifiers", () => {
  const a = pushAppForOrigin(main)!, b = pushAppForOrigin(vip)!;
  const id = pushExternalId(actor, a, nonce, env.MONITORIA_PUSH_IDENTITY_SECRET);
  assert.doesNotMatch(id, /synthetic-user|synthetic-org/);
  for (const value of [
    pushExternalId({ ...actor, userId: "b" }, a, nonce, env.MONITORIA_PUSH_IDENTITY_SECRET),
    pushExternalId({ ...actor, organizationId: "b" }, a, nonce, env.MONITORIA_PUSH_IDENTITY_SECRET),
    pushExternalId(actor, a, "other", env.MONITORIA_PUSH_IDENTITY_SECRET),
    pushExternalId(actor, b, nonce, env.MONITORIA_PUSH_IDENTITY_SECRET),
  ]) assert.notEqual(value, id);
});
test("default OFF and Preview GET are honest; no provider access or binding cookie", async () => {
  let calls = 0;
  const handlers = createPushHandlers({ actor: async () => actor, env: {}, limit: async () => true, fetchProvider: async () => { calls++; throw Error("network_not_permitted"); } });
  const response = await handlers.GET(new Request(main + "/api/avisos/push"));
  const data = await response.json();
  assert.equal(data.status, "configuration_pending"); assert.equal(data.deliveryEnabled, false);
  assert.equal(data.registrationEnabled, false); assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal((await (await handlers.GET(new Request("https://preview.vercel.app/api/avisos/push"))).json()).status, "origin_unavailable");
  assert.equal(calls, 0);
});
test("auth and MFA failures never mint an identity, including forged org and provider IDs", async () => {
  for (const status of [401, 403, 503]) {
    const handlers = createPushHandlers({ actor: async () => { throw new PushAccessError(status, "denied"); }, env, limit: async () => true });
    const response = await handlers.POST(post(main, { action: "prepare", consent: true }));
    assert.equal(response.status, status); assert.equal(response.headers.get("set-cookie"), null);
  }
  const handlers = createPushHandlers({ actor: async () => actor, env, limit: async () => true });
  for (const body of [{ action: "prepare", consent: true, organizationId: "foreign" }, { action: "prepare", consent: true, appId: pushAppForOrigin(vip)!.appId }, { action: "prepare", consent: false }]) {
    assert.equal((await handlers.POST(post(main, body))).status, 400);
  }
  assert.equal((await handlers.POST(post(main, { action: "prepare", consent: true }, true, vip))).status, 403);
  assert.equal((await handlers.POST(post("https://preview.vercel.app", { action: "prepare", consent: true }))).status, 403);
});
test("prepare requires explicit consent; cookie is host-only HttpOnly/Secure; all sends remain false", async () => {
  const handlers = createPushHandlers({ actor: async () => actor, env, limit: async () => true });
  for (const origin of [main, vip]) {
    const response = await handlers.POST(post(origin, { action: "prepare", consent: true }));
    assert.equal(response.status, 200);
    const data = await response.json(), cookie = response.headers.get("set-cookie")!;
    assert.equal(data.appId, pushAppForOrigin(origin)!.appId); assert.equal(data.deliveryEnabled, false);
    assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/); assert.doesNotMatch(cookie, /Domain=/);
    assert.ok(data.externalId); assert.ok(data.sessionKey);
    assert.doesNotMatch(JSON.stringify(data), /synthetic-standard-no-network|synthetic-vip-no-network|identity-seed/);
  }
});
test("provider confirmation is scoped/read-only, rejects foreign and inactive subscriptions", async () => {
  for (const origin of [main, vip]) {
    const app = pushAppForOrigin(origin)!;
    const externalId = pushExternalId(actor, app, nonce, env.MONITORIA_PUSH_IDENTITY_SECRET);
    let remote: any = { identity: { external_id: externalId }, subscriptions: [{ id: subscriptionId, enabled: true, type: "ChromePush" }] };
    let calls = 0;
    const handlers = createPushHandlers({ actor: async () => actor, env, limit: async () => true, fetchProvider: async (url, options) => {
      calls++; assert.equal(options?.method, "GET"); assert.equal(options?.redirect, "error");
      assert.ok(String(url).startsWith("https://api.onesignal.com/apps/" + app.appId + "/users/by/external_id/" + externalId));
      assert.ok(new Headers(options?.headers).get("authorization")?.startsWith("Key synthetic-"));
      return Response.json(remote);
    } });
    const request = () => post(origin, { action: "confirm", subscriptionId });
    const success = await handlers.POST(request()); assert.equal(success.status, 200);
    assert.deepEqual(await success.json(), { ok: true, confirmed: true, persisted: true, deliveryEnabled: false });
    remote.identity.external_id = pushExternalId({ ...actor, organizationId: "foreign" }, app, nonce, env.MONITORIA_PUSH_IDENTITY_SECRET);
    assert.equal((await handlers.POST(request())).status, 409);
    remote.identity.external_id = externalId; remote.subscriptions[0].enabled = false;
    assert.equal((await handlers.POST(request())).status, 409);
    remote.subscriptions[0].enabled = true; remote.subscriptions[0].type = "SMS";
    assert.equal((await handlers.POST(request())).status, 409);
    assert.equal((await handlers.POST(post(origin, { action: "confirm", subscriptionId }, false))).status, 409);
    assert.equal(calls, 5); // a disabled subscription is re-read once before rejection
  }
});
test("provider errors and rate limits cannot become successful confirmations", async () => {
  const limited = createPushHandlers({ actor: async () => actor, env, limit: async () => false });
  assert.equal((await limited.POST(post(main, { action: "prepare", consent: true }))).status, 429);
  const handlers = createPushHandlers({ actor: async () => actor, env, limit: async () => true, fetchProvider: async () => { throw Error("synthetic_network_failure"); } });
  const response = await handlers.POST(post(main, { action: "confirm", subscriptionId }));
  assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /synthetic_network_failure|synthetic-standard/);
});
test("revocation clears only own host binding and does not require a live session or call provider", async () => {
  const handlers = createPushHandlers({ actor: async () => { throw Error("expired"); }, env, limit: async () => { throw Error("must_not_call"); } });
  const response = await handlers.DELETE(new Request(vip + "/api/avisos/push", { method: "DELETE", headers: { origin: vip } }));
  // The device cookie survives so the same browser can re-activate the same device.
  assert.equal(response.status, 204); assert.equal(response.headers.get("set-cookie"), null);
  assert.equal((await handlers.DELETE(new Request(vip + "/api/avisos/push", { method: "DELETE", headers: { origin: main } }))).status, 403);
});
test("future channel is exclusive and paid channels require a credit reservation contract", () => {
  assert.equal(FutureAvisoChannelSchema.safeParse({ channel: "push", creditReservationId: null }).success, true);
  assert.equal(FutureAvisoChannelSchema.safeParse({ channel: ["sms", "whatsapp"], creditReservationId: subscriptionId }).success, false);
  assert.equal(FutureAvisoChannelSchema.safeParse({ channel: "sms", creditReservationId: null }).success, false);
  assert.equal(FutureAvisoChannelSchema.safeParse({ channel: "whatsapp", creditReservationId: subscriptionId }).success, true);
});

test("read-only reload context requires the existing host device cookie; no cookie is minted and OFF reveals no alias", async () => {
  const handlers = createPushHandlers({ actor: async () => actor, env, limit: async () => true });
  const url = main + "/api/avisos/push";
  const without = await handlers.GET(new Request(url));
  assert.equal((await without.json()).externalId, undefined); assert.equal(without.headers.get("set-cookie"), null);
  const withCookie = await handlers.GET(new Request(url, { headers: { cookie: PUSH_DEVICE_COOKIE + "=" + nonce } }));
  const data = await withCookie.json();
  assert.equal(data.externalId, pushExternalId(actor, pushAppForOrigin(main)!, nonce, env.MONITORIA_PUSH_IDENTITY_SECRET));
  assert.equal(withCookie.headers.get("set-cookie"), null);
  const off = createPushHandlers({ actor: async () => actor, env: {}, limit: async () => true });
  assert.equal((await (await off.GET(new Request(url, { headers: { cookie: PUSH_DEVICE_COOKIE + "=" + nonce } }))).json()).externalId, undefined);
});

test("database OFF cannot advertise ready even if external enrollment variables were enabled",async()=>{
 const handlers=createPushHandlers({actor:async()=>actor,env,limit:async()=>true,store:{call:async()=>({enrollmentEnabled:false})}});
 const result=await (await handlers.GET(new Request(main+"/api/avisos/push"))).json();
 assert.equal(result.registrationEnabled,false);assert.equal(result.status,"configuration_pending");assert.equal(result.externalId,undefined);
});
test("stale/failed durable revocation never clears the host capability or asserts success",async()=>{
 const handlers=createPushHandlers({actor:async()=>actor,env,limit:async()=>true,store:{call:async()=>{throw Error("stale-generation-or-network");}}});
 const r=await handlers.DELETE(new Request(main+"/api/avisos/push",{method:"DELETE",headers:{origin:main,cookie:PUSH_DEVICE_COOKIE+"="+nonce,"x-monitoria-push-generation":"1"}}));
 assert.equal(r.status,503);assert.equal(r.headers.get("set-cookie"),null);
});
test("authenticated push body is bounded by UTF-8 bytes even without Content-Length",async()=>{
 const handlers=createPushHandlers({actor:async()=>actor,env,limit:async()=>true});
 const r=await handlers.POST(new Request(main+"/api/avisos/push",{method:"POST",headers:{origin:main},body:JSON.stringify({action:"prepare",consent:true,padding:"ã".repeat(600)})}));assert.equal(r.status,400);
});

test("new OneSignal user can appear after temporary propagation delay without duplicate writes", async () => {
  for (const origin of [main, vip]) {
    const app = pushAppForOrigin(origin)!;
    const externalId = pushExternalId(actor, app, nonce, env.MONITORIA_PUSH_IDENTITY_SECRET);
    let calls = 0, confirms = 0;
    const handlers = buildPushHandlers({
      actor: async () => actor, env, limit: async () => true,
      store: { call: async action => {
        if (action === "confirm") { confirms++; return { persisted: true }; }
        return syntheticStore.call(action);
      } },
      fetchProvider: async () => {
        calls++;
        return calls === 1 ? Response.json({ errors: ["not_found"] }, { status: 404 })
          : Response.json({ identity: { external_id: externalId },
              subscriptions: [{ id: subscriptionId, enabled: true, type: "ChromePush" }] });
      },
    });
    const response = await handlers.POST(post(origin, { action: "confirm", subscriptionId }));
    assert.equal(response.status, 200);
    assert.equal(calls, 2);
    assert.equal(confirms, 1);
    assert.equal((await response.json()).deliveryEnabled, false);
  }
});
test("pending provider subscription never confirms or creates a binding", async () => {
  let confirms = 0, calls = 0;
  const handlers = buildPushHandlers({
    actor: async () => actor, env, limit: async () => true,
    store: { call: async action => {
      if (action === "confirm") { confirms++; return { persisted: true }; }
      return syntheticStore.call(action);
    } },
    fetchProvider: async () => { calls++; return Response.json({ errors: ["not_found"] }, { status: 404 }); },
  });
  const response = await handlers.POST(post(main, { action: "confirm", subscriptionId }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "push_confirmation_pending");
  assert.equal(calls, 2);
  assert.equal(confirms, 0);
});
test("rejected REST key never triggers a provider retry or binds a subscription", async () => {
  let confirms = 0, calls = 0;
  const handlers = buildPushHandlers({
    actor: async () => actor, env, limit: async () => true,
    store: { call: async action => {
      if (action === "confirm") { confirms++; return { persisted: true }; }
      return syntheticStore.call(action);
    } },
    fetchProvider: async () => { calls++; return Response.json({ errors: ["unauthorized"] }, { status: 401 }); },
  });
  const response = await handlers.POST(post(vip, { action: "confirm", subscriptionId }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "push_provider_configuration_unavailable");
  assert.equal(calls, 1);
  assert.equal(confirms, 0);
});

test("inactive provider subscription gives a bounded diagnosis but cannot persist a binding", async () => {
  const app = pushAppForOrigin(main)!;
  const externalId = pushExternalId(actor, app, nonce, env.MONITORIA_PUSH_IDENTITY_SECRET);
  let confirms = 0;
  const entries: unknown[][] = [];
  const oldWarn = console.warn;
  console.warn = (...args: unknown[]) => { entries.push(args); };
  try {
    for (const remote of [
      { id: subscriptionId, enabled: false, type: "ChromePush" },
      { id: subscriptionId, enabled: true, type: "SMS" },
    ]) {
      const handlers = buildPushHandlers({
        actor: async () => actor, env, limit: async () => true,
        store: { call: async action => {
          if (action === "confirm") { confirms++; return { persisted: true }; }
          return syntheticStore.call(action);
        } },
        fetchProvider: async () => Response.json({
          identity: { external_id: externalId }, subscriptions: [remote],
        }),
      });
      const receipt = await handlers.POST(post(main, { action: "confirm", subscriptionId }));
      assert.equal(receipt.status, 409);
      assert.equal((await receipt.json()).error, "push_not_confirmed");
    }
    assert.equal(confirms, 0);
    const notes = entries.filter(e => e[0] === "avisos_push_provider_subscription_not_ready").map(e => e[1]);
    assert.deepEqual(notes, [
      { variant: "standard", enabled: "no", webType: "recognized" },
      { variant: "standard", enabled: "yes", webType: "unsupported" },
    ]);
    assert.doesNotMatch(JSON.stringify(notes), new RegExp(subscriptionId+"|"+externalId));
  } finally { console.warn = oldWarn; }
});


test("account replacement revokes only the captured alias/generation and preserves the host cookie",async()=>{
 for(const match of [true,false]){
  let revokes=0;
  const externalId=pushExternalId(actor,pushAppForOrigin(vip)!,nonce,env.MONITORIA_PUSH_IDENTITY_SECRET);
  const handlers=createPushHandlers({actor:async()=>actor,env,limit:async()=>true,store:{
   matchesBinding:async input=>{assert.deepEqual(input,{origin:vip,deviceId:nonce,externalId,generation:4});return match;},
   call:async(action,input)=>{assert.equal(action,"revoke");assert.equal(input.generation,4);revokes++;return {revoked:true};}}});
  const response=await handlers.DELETE(new Request(vip+"/api/avisos/push",{method:"DELETE",headers:{origin:vip,cookie:PUSH_DEVICE_COOKIE+"="+nonce,"x-monitoria-push-generation":"4","x-monitoria-push-alias":externalId,"x-monitoria-push-reason":"account_change"}}));
  assert.equal(response.status,204);assert.equal(response.headers.get("set-cookie"),null);assert.equal(revokes,match?1:0);
 }
});

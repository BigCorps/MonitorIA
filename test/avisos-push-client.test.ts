import test from "node:test";
import assert from "node:assert/strict";
import { PushController } from "../src/avisos/push-controller";
import { loadPushSdk, unsubscribeOwnWorker } from "../src/avisos/push-browser";
import { pushAppForOrigin } from "../src/avisos/push-config";
import type { OneSignalV16, PushContext } from "../src/avisos/push-types";

function fixture(origin = "https://monitoria.cam") {
  const calls: string[] = [];
  let allowConfirm = true, permissionGate: Promise<void> | null = null;
  const app = pushAppForOrigin(origin);
  let context: PushContext = { ok: true, status: "ready", origin, appId: app?.appId ?? null, registrationEnabled: true,
    deliveryEnabled: false, externalId: "opaque-synthetic-identity", sessionKey: "synthetic-session" };
  const sdk: OneSignalV16 = {
    init: async () => { calls.push("init"); },
    setConsentRequired: () => { calls.push("required"); },
    setConsentGiven: value => { calls.push("consent:" + value); },
    login: async id => { calls.push("login"); sdk.User.externalId = id; },
    logout: async () => { calls.push("logout"); sdk.User.externalId = null; },
    User: { externalId: null, addEventListener: () => {}, removeEventListener: () => {},
      PushSubscription: { id: null, optedIn: false, addEventListener: () => {}, removeEventListener: () => {},
        optIn: async () => { calls.push("optIn"); sdk.User.PushSubscription.optedIn = true; sdk.User.PushSubscription.id = "synthetic-subscription"; },
        optOut: async () => { calls.push("optOut"); sdk.User.PushSubscription.optedIn = false; },
      },
    },
    Notifications: { permission: false, requestPermission: async () => {
      calls.push("permission"); if (permissionGate) await permissionGate; sdk.Notifications.permission = true;
    } },
  };
  const controller = new PushController({ origin, load: async () => { calls.push("load"); return sdk; },
    context: async () => { calls.push("context"); return context; },
    confirm: async () => { calls.push("confirm"); return allowConfirm; },
    unsubscribeNative: async () => { calls.push("native"); }, clearBinding: async () => { calls.push("clear"); } });
  return { sdk, controller, calls, setContext: (value: PushContext) => { context = value; }, context,
    failConfirm: () => { allowConfirm = false; }, gatePermission: (gate: Promise<void>) => { permissionGate = gate; } };
}
for (const origin of ["https://monitoria.cam", "https://vip.monitoria.cam"]) {
  test(origin + ": prepare does not prompt; verified requires permission, active subscription, identity and server consistency", async () => {
    const f = fixture(origin);
    await assert.rejects(() => f.controller.prepare(false), /consent_or_origin/);
    assert.equal(f.calls.length, 0);
    await Promise.all([f.controller.prepare(true), f.controller.prepare(true)]);
    assert.equal(f.calls.filter(c => c === "load").length, 1);
    assert.ok(!f.calls.includes("permission")); assert.ok(!f.calls.includes("optIn"));
    assert.equal(f.controller.snapshot.identityConfirmed, false);
    const pending = f.controller.requestPermission();
    assert.equal(f.calls.at(-1), "permission"); // Native request begins in the gesture, before network context refresh.
    await pending;
    assert.equal(f.controller.snapshot.phase, "verified");
    assert.equal(f.controller.snapshot.permission, true); assert.equal(f.controller.snapshot.optedIn, true);
    assert.ok(f.controller.snapshot.subscriptionId); assert.equal(f.controller.snapshot.identityConfirmed, true);
    await f.controller.revoke();
    const tail = f.calls.slice(-5);
    assert.deepEqual(tail, ["optOut", "logout", "consent:false", "native", "clear"]);
    assert.equal(f.controller.snapshot.phase, "revoked"); assert.equal(f.controller.snapshot.subscriptionId, null);
  });
}
test("Preview and unknown HTTPS origins never load the provider", async () => {
  const f = fixture("https://preview.vercel.app");
  await assert.rejects(() => f.controller.prepare(true), /consent_or_origin/);
  assert.equal(f.calls.length, 0);
});
test("configuration OFF, wrong app and wrong browser origin fail before SDK load", async () => {
  for (const patch of [{ registrationEnabled: false }, { appId: pushAppForOrigin("https://vip.monitoria.cam")!.appId }, { origin: "https://vip.monitoria.cam" }]) {
    const f = fixture(); f.setContext({ ...f.context, ...patch });
    await assert.rejects(() => f.controller.prepare(true)); assert.ok(!f.calls.includes("load"));
  }
});
test("account/context change during permission never confirms old identity", async () => {
  const f = fixture(); await f.controller.prepare(true);
  f.setContext({ ...f.context, externalId: "other-organization" });
  await assert.rejects(() => f.controller.requestPermission(), /identity_changed/);
  assert.ok(!f.calls.includes("optIn")); assert.ok(!f.calls.includes("confirm"));
  assert.ok(f.calls.includes("native")); assert.equal(f.controller.snapshot.identityConfirmed, false);
});
test("logout cancels a pending permission/login and cleans once without reactivating", async () => {
  const f = fixture(); await f.controller.prepare(true);
  let release!: () => void;
  f.gatePermission(new Promise<void>(resolve => { release = resolve; }));
  const pending = f.controller.requestPermission();
  const revoke = f.controller.revoke(), again = f.controller.revoke();
  assert.equal(revoke, again);
  await assert.rejects(() => f.controller.prepare(true));
  release();
  await assert.rejects(() => pending, /cancelled/); await revoke;
  assert.ok(!f.calls.includes("optIn")); assert.ok(!f.calls.includes("confirm"));
  assert.equal(f.calls.filter(c => c === "logout").length, 1);
  assert.equal(f.controller.snapshot.phase, "revoked");
});
test("failed provider consistency and missing subscription cannot claim verified", async () => {
  const f = fixture(); await f.controller.prepare(true); f.failConfirm();
  await assert.rejects(() => f.controller.requestPermission(), /not_confirmed/);
  assert.equal(f.controller.snapshot.identityConfirmed, false); assert.ok(f.calls.includes("native"));
  const g = fixture(); await g.controller.prepare(true);
  g.sdk.Notifications.permission = true; g.sdk.User.PushSubscription.optedIn = true;
  await g.controller.confirm();
  assert.equal(g.controller.snapshot.identityConfirmed, false); assert.ok(!g.calls.includes("confirm"));
});
test("revocation still attempts logout, consent withdrawal and native fallback when optOut fails", async () => {
  const f = fixture(); await f.controller.prepare(true);
  f.sdk.User.PushSubscription.optOut = async () => { f.calls.push("optOut-failed"); throw Error("synthetic"); };
  await assert.rejects(() => f.controller.revoke(), /revocation_incomplete/);
  assert.deepEqual(f.calls.slice(-5), ["optOut-failed", "logout", "consent:false", "native", "clear"]);
  assert.equal(f.controller.snapshot.phase, "unavailable");
});
test("native revocation cannot touch root PWA/TWA registration", async () => {
  let calls = 0;
  const root: any = { scope: "https://monitoria.cam/", pushManager: { getSubscription: async () => { calls++; } } };
  await unsubscribeOwnWorker({ getRegistration: async () => root } as any, "https://monitoria.cam");
  assert.equal(calls, 0);
  const own: any = { scope: "https://monitoria.cam/onesignal/", pushManager: { getSubscription: async () => ({ unsubscribe: async () => { calls++; return true; } }) } };
  await unsubscribeOwnWorker({ getRegistration: async () => own } as any, "https://monitoria.cam");
  assert.equal(calls, 1);
});
test("browser SDK is single-flight across remounts and StrictMode, with scoped worker and no auto prompt", async () => {
  const f = fixture(), scripts: any[] = [];
  const win: any = { location: { origin: "https://monitoria.cam" }, isSecureContext: true,
    setTimeout, clearTimeout, document: { getElementById: () => null, querySelector: () => null,
      createElement: () => ({}), head: { appendChild: (script: any) => {
        scripts.push(script);
        queueMicrotask(() => { void win.OneSignalDeferred[0](f.sdk); });
      } } },
  };
  let options: any = null;
  f.sdk.init = async value => { f.calls.push("init"); options = value; };
  const first = loadPushSdk(win), second = loadPushSdk(win);
  assert.equal(first, second); await first;
  assert.equal(scripts.length, 1); assert.equal(f.calls.filter(c => c === "init").length, 1);
  assert.equal(options.appId, pushAppForOrigin(win.location.origin)!.appId);
  assert.equal(options.serviceWorkerParam.scope, "/onesignal/");
  assert.equal(options.notifyButton.enable, false); assert.equal(options.welcomeNotification.disable, true);
  assert.ok(!f.calls.includes("permission")); assert.equal(scripts[0].defer, true);
});

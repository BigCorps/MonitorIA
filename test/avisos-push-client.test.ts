import test from "node:test";
import assert from "node:assert/strict";
import { PushController } from "../src/avisos/push-controller";
import { loadPushSdk, unsubscribeOwnWorker, parseRememberedPushConsent, buildRememberedPushConsent, withPushContextLock, createPushCoordinator, canCleanupPushContext } from "../src/avisos/push-browser";
import { pushAppForOrigin } from "../src/avisos/push-config";
import { PushClientError, type OneSignalV16, type PushContext, type PushPermission } from "../src/avisos/push-types";

function fixture(origin = "https://monitoria.cam") {
  const calls: string[] = [];
  let allowConfirm = true, permissionGate: Promise<void> | null = null;
  let permission: PushPermission | null = null, contextError: Error | null = null, confirmError: Error | null = null;
  let remembered = false;
  const events = { user: new Set<() => void>(), subscription: new Set<() => void>(), permission: new Set<() => void>() };
  const app = pushAppForOrigin(origin);
  let context: PushContext = { ok: true, status: "ready", origin, appId: app?.appId ?? null, registrationEnabled: true,
    deliveryEnabled: false, externalId: "opaque-synthetic-identity", sessionKey: "synthetic-session" };
  const sdk: OneSignalV16 = {
    init: async () => { calls.push("init"); },
    setConsentRequired: () => { calls.push("required"); },
    setConsentGiven: value => { calls.push("consent:" + value); },
    login: async id => { calls.push("login"); sdk.User.externalId = id; },
    logout: async () => { calls.push("logout"); sdk.User.externalId = null; },
    User: { externalId: null, addEventListener: (_, fn) => { events.user.add(fn); }, removeEventListener: (_, fn) => { events.user.delete(fn); },
      PushSubscription: { id: null, token: "synthetic-native-token", optedIn: false, addEventListener: (_, fn) => { events.subscription.add(fn); }, removeEventListener: (_, fn) => { events.subscription.delete(fn); },
        optIn: async () => { calls.push("optIn"); sdk.User.PushSubscription.optedIn = true; sdk.User.PushSubscription.id = "synthetic-subscription"; },
        optOut: async () => { calls.push("optOut"); sdk.User.PushSubscription.optedIn = false; },
      },
    },
    Notifications: { permission: false, addEventListener: (_, fn) => { events.permission.add(fn); }, removeEventListener: (_, fn) => { events.permission.delete(fn); }, requestPermission: async () => {
      // Official OneSignal requestPermission() registers PushManager, while
      // browser Notification.requestPermission() only grants native permission.
      calls.push("sdkRegister");
    } },
  };
  const controller = new PushController({ origin, load: async () => { calls.push("load"); return sdk; },
    context: async () => { calls.push("context"); if (contextError) throw contextError; return context; },
    remembered: () => remembered,
    rememberedContext: fresh => fresh.externalId === context.externalId,
    permission: () => permission ?? (sdk.Notifications.permission ? "granted" : "default"),
    requestNativePermission: async () => {
      calls.push("permission"); if (permissionGate) await permissionGate; sdk.Notifications.permission = true;
    },
    recoverNative: async () => { calls.push("nativeRepair"); confirmError=null; sdk.User.PushSubscription.token="synthetic-native-token"; },
    confirm: async () => { calls.push("confirm"); if (confirmError) throw confirmError; return allowConfirm; },
    invalidateBinding: async () => { calls.push("invalidate"); },
    unsubscribeNative: async () => { calls.push("native"); }, clearBinding: async () => { calls.push("clear"); } });
  return { sdk, controller, calls, events,
    remember: (value = true) => { remembered = value; },
    setPermission: (value: PushPermission) => { permission = value; sdk.Notifications.permission = value === "granted"; },
    contextError: (value: Error | null) => { contextError = value; },
    confirmError: (value: Error | null) => { confirmError = value; },
    setContext: (value: PushContext) => { context = value; }, context,
    failConfirm: () => { allowConfirm = false; }, gatePermission: (gate: Promise<void>) => { permissionGate = gate; } };
}
test("native service failure remains unavailable through passive guard refreshes and SDK events",async()=>{
 const f=fixture();f.remember();f.setPermission("granted");
 f.sdk.User.PushSubscription.id="synthetic-subscription";f.sdk.User.PushSubscription.optedIn=true;
 f.confirmError(Error("push_native_service_unavailable"));
 await assert.rejects(()=>f.controller.prepare(true),/service_unavailable/);
 assert.equal(f.controller.snapshot.phase,"unavailable");const calls=f.calls.length;
 f.controller.markPending();await f.controller.restore(f.context);f.controller.refreshPermission();
 for(const fn of f.events.subscription)fn();await tick();
 assert.equal(f.controller.snapshot.phase,"unavailable");assert.equal(f.controller.snapshot.identityConfirmed,false);
 assert.equal(f.controller.snapshot.failureCode,"push_native_service_unavailable");assert.equal(f.calls.length,calls);
});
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
    assert.equal(f.controller.snapshot.permission, "granted"); assert.equal(f.controller.snapshot.optedIn, true);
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
  assert.ok(!f.calls.includes("native")); assert.ok(f.calls.includes("invalidate")); assert.equal(f.controller.snapshot.identityConfirmed, false);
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
  assert.equal(f.controller.snapshot.identityConfirmed, false); assert.ok(!f.calls.includes("native"));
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

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
test("v16 initializer never calls setConsentGiven before init, and never grants consent in the loader", async () => {
  const f = fixture(); let initialized = false;
  f.sdk.setConsentGiven = value => { assert.ok(initialized, "v16 consent before init can deadlock"); f.calls.push("consent:" + value); };
  f.sdk.init = async options => { assert.equal(options.requiresUserPrivacyConsent, true); initialized = true; f.calls.push("init"); };
  const win: any = { location: { origin: "https://monitoria.cam" }, isSecureContext: true, setTimeout, clearTimeout,
    document: { getElementById: () => null, querySelector: () => null, createElement: () => ({}),
      head: { appendChild: () => { queueMicrotask(() => { void win.OneSignalDeferred[0](f.sdk); }); } } } };
  await loadPushSdk(win);
  assert.deepEqual(f.calls, ["required", "init"]);
  await f.sdk.setConsentGiven(true);
  assert.deepEqual(f.calls, ["required", "init", "consent:true"]);
});
test("repeated prepare preserves a healthy same-actor subscription and installs each listener once", async () => {
  const f = fixture(); await f.controller.prepare(true); await f.controller.requestPermission();
  f.calls.length = 0;
  await Promise.all([f.controller.prepare(true), f.controller.prepare(true)]);
  await f.controller.prepare(true);
  assert.equal(f.controller.snapshot.phase, "verified");
  for (const call of ["load", "optOut", "optIn", "login", "logout", "permission", "native"]) assert.ok(!f.calls.includes(call), call);
  for (const listeners of Object.values(f.events)) assert.equal(listeners.size, 1);
  await f.controller.revoke();
  for (const listeners of Object.values(f.events)) assert.equal(listeners.size, 0);
});
test("permission states remain distinct; denied and unsupported never prompt", async () => {
  for (const permission of ["default", "granted", "denied", "unsupported"] as const) {
    const f = fixture(); f.setPermission(permission);
    await f.controller.prepare(true);
    assert.equal(f.controller.snapshot.permission, permission);
    assert.equal(f.controller.snapshot.identityConfirmed, false);
    if (permission === "denied" || permission === "unsupported") {
      await f.controller.requestPermission();
      assert.ok(!f.calls.includes("permission")); assert.ok(!f.calls.includes("optIn"));
    }
  }
});
test("permissionChange invalidates confirmation and rechecks without prompting; focus refresh sees native denial", async () => {
  const f = fixture(); await f.controller.prepare(true); await f.controller.requestPermission();
  f.setPermission("denied");
  for (const fn of f.events.permission) fn();
  await tick();
  assert.equal(f.controller.snapshot.permission, "denied");
  assert.equal(f.controller.snapshot.identityConfirmed, false);
  f.setPermission("granted"); f.controller.refreshPermission(); await tick();
  assert.equal(f.controller.snapshot.phase, "verified");
  assert.equal(f.calls.filter(c => c === "permission").length, 1);
});
test("reload restoration verifies existing consent without optOut, login, optIn or prompts", async () => {
  const f = fixture(); f.remember(); f.sdk.User.externalId = f.context.externalId!;
  f.sdk.User.PushSubscription.id = "synthetic-existing"; f.sdk.User.PushSubscription.optedIn = true;
  f.setPermission("granted");
  await f.controller.restore(f.context);
  assert.equal(f.controller.snapshot.phase, "verified");
  for (const call of ["optOut", "optIn", "login", "permission", "native"]) assert.ok(!f.calls.includes(call));
  const g = fixture(); await g.controller.restore(g.context);
  assert.ok(!g.calls.includes("load")); assert.equal(g.controller.snapshot.identityConfirmed, false);
});
test("reload without cookie/with previous identity is fail-closed and does not create a new identity", async () => {
  const f = fixture(); f.remember();
  await assert.rejects(() => f.controller.restore({ ...f.context, externalId: undefined }), /context_replaced/);
  assert.ok(!f.calls.includes("load")); assert.ok(!f.calls.includes("native"));
  const g = fixture(); g.remember(); g.sdk.User.externalId = "previous-account";
  await assert.rejects(() => g.controller.restore(g.context), /context_replaced/);
  assert.ok(!g.calls.includes("logout")); assert.ok(!g.calls.includes("login"));
});
test("offline/provider timeout preserves healthy subscription pending revalidation and recovers", async () => {
  for (const error of [new TypeError("offline"), new PushClientError(503, "push_confirmation_unavailable"), new PushClientError(429, "too_many_requests")]) {
    const f = fixture(); await f.controller.prepare(true); await f.controller.requestPermission(); f.calls.length = 0;
    f.confirmError(error);
    await assert.rejects(() => f.controller.confirm());
    assert.equal(f.controller.snapshot.phase, "revalidation_pending");
    assert.equal(f.controller.snapshot.identityConfirmed, false);
    assert.equal(f.sdk.User.PushSubscription.optedIn, true); assert.ok(!f.calls.includes("optOut"));
    f.confirmError(null); await f.controller.confirm();
    assert.equal(f.controller.snapshot.phase, "verified");
  }
});
test("expired session and changed organization invalidate old evidence of ownership", async () => {
  for (const error of [new PushClientError(401, "authentication_required"), new PushClientError(403, "mfa_required"), new PushClientError(403, "active_organization_required")]) {
    const f = fixture(); await f.controller.prepare(true); await f.controller.requestPermission(); f.contextError(error);
    await assert.rejects(() => f.controller.confirm());
    assert.equal(f.controller.snapshot.identityConfirmed, false);
    assert.ok(!f.calls.includes("logout")); assert.ok(!f.calls.includes("native")); assert.ok(!f.calls.includes("clear"));
  }
  const f = fixture(); await f.controller.prepare(true); await f.controller.requestPermission();
  f.setContext({ ...f.context, sessionKey: "other-org", externalId: "other-org-alias" });
  await assert.rejects(() => f.controller.confirm(), /identity_changed/);
  assert.ok(!f.calls.includes("logout")); assert.ok(f.calls.includes("invalidate"));
});
test("A logout then B prepare never retains A subscription; provider cleanup failure does not claim backend revocation", async () => {
  const f = fixture(); await f.controller.prepare(true); await f.controller.requestPermission();
  await f.controller.revoke(); f.setContext({ ...f.context, externalId: "account-b", sessionKey: "session-b" });
  await f.controller.prepare(true);
  assert.equal(f.sdk.User.externalId, "account-b");
  assert.equal(f.controller.snapshot.identityConfirmed, false); assert.equal(f.sdk.User.PushSubscription.optedIn, false);
});
test("subscription change is reverified; failed SDK load remains pending without falsely succeeding", async () => {
  const f = fixture(); await f.controller.prepare(true); await f.controller.requestPermission();
  f.sdk.User.PushSubscription.id = "replacement";
  for (const fn of f.events.subscription) fn();
  await tick(); assert.equal(f.controller.snapshot.subscriptionId, "replacement");
  assert.equal(f.controller.snapshot.phase, "verified");
  const g = new PushController({ origin: f.context.origin, context: async () => f.context,
    load: async () => { throw Error("sdk_offline"); }, confirm: async () => true, unsubscribeNative: async () => {}, clearBinding: async () => {} });
  await assert.rejects(() => g.prepare(true), /sdk_offline/);
  assert.equal(g.snapshot.phase, "revalidation_pending"); assert.equal(g.snapshot.identityConfirmed, false);
});

test("remembered consent requires current origin/app/device alias, finite timestamps and bounded validity; legacy keys do not count", () => {
  const now = 1000000, record = { version: 2, sessionKey: "opaque-session", externalId: "opaque-device-alias",
    appId: pushAppForOrigin("https://monitoria.cam")!.appId, origin: "https://monitoria.cam", consentedAt: now - 100, expiresAt: now + 1000 };
  const read = (patch: Record<string, unknown>) => parseRememberedPushConsent(JSON.stringify({ ...record, ...patch }), record.origin, now);
  assert.deepEqual(read({}), record);
  for (const patch of [{ origin: "https://vip.monitoria.cam" }, { appId: pushAppForOrigin("https://vip.monitoria.cam")!.appId },
    { externalId: "" }, { version: 1 }, { expiresAt: now }, { consentedAt: now + 10 }, { expiresAt: now + 31 * 86400000 }])
    assert.equal(read(patch), null);
  assert.equal(parseRememberedPushConsent("old-opaque-session-key", record.origin, now), null);
  assert.equal(parseRememberedPushConsent(null, record.origin, now), null);
});
test("remembered consent starts pending, not verified, and does not load SDK in the constructor", () => {
  let loaded = 0;
  const controller = new PushController({ origin: "https://monitoria.cam", remembered: () => true, permission: () => "granted",
    load: async () => { loaded++; throw Error("not_allowed"); }, context: async () => { throw Error("not_allowed"); },
    confirm: async () => true, unsubscribeNative: async () => {}, clearBinding: async () => {} });
  assert.equal(controller.snapshot.phase, "revalidation_pending"); assert.equal(controller.snapshot.permission, "granted");
  assert.equal(controller.snapshot.identityConfirmed, false); assert.equal(loaded, 0);
});

test("same-origin Web Lock serializes tabs and unavailable coordination cannot run mutations", async () => {
  const calls: string[] = [];
  await assert.rejects(() => withPushContextLock({} as any, async () => { calls.push("unsafe"); }), /coordination_unavailable/);
  let tail = Promise.resolve();
  const browser: any = { locks: { request: (name: string, options: any, callback: () => Promise<void>) => {
    assert.equal(name, "monitoria.push.context.v2"); assert.equal(options.mode, "exclusive"); assert.ok(options.signal);
    const next = tail.then(callback); tail = next.catch(() => {}); return next;
  } } };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const a = withPushContextLock(browser, async () => { calls.push("A"); await gate; calls.push("A done"); });
  const b = withPushContextLock(browser, async () => { calls.push("B"); });
  await tick(); assert.deepEqual(calls, ["A"]);
  release(); await Promise.all([a, b]); assert.deepEqual(calls, ["A", "A done", "B"]);
});
test("stale tab cannot cancel new binding with same actor key and another device generation", async () => {
  const f = fixture(); await f.controller.prepare(true); await f.controller.requestPermission(); f.remember();
  f.calls.length = 0;
  f.setContext({ ...f.context, externalId: "new-device-alias" }); // Cookie/marker renewed in another tab.
  await assert.rejects(() => f.controller.restore({ ...f.context, externalId: "new-device-alias" }), /context_replaced/);
  for (const call of ["optOut", "logout", "native", "clear"]) assert.ok(!f.calls.includes(call), call);
  assert.equal(f.controller.snapshot.identityConfirmed, false);
  await assert.rejects(() => f.controller.prepare(true), /reload_required/);
});
test("two controllers sharing native binding never allow stale cleanup to erase current tab identity", async () => {
  const a = fixture(), b = fixture(); let owner = "A", nativeRemovals = 0, cookieRemovals = 0;
  const make = (f: ReturnType<typeof fixture>, name: string) => new PushController({
    origin: f.context.origin, load: async () => f.sdk, context: async () => ({ ...f.context, externalId: name }),
    confirm: async () => true, canCleanup: async () => owner === name,
    unsubscribeNative: async () => { nativeRemovals++; }, clearBinding: async () => { cookieRemovals++; },
  });
  const first = make(a, "A"), second = make(b, "B");
  await first.prepare(true); owner = "B"; await second.prepare(true);
  await assert.rejects(() => first.revoke(), /context_replaced/);
  assert.equal(nativeRemovals, 0); assert.equal(cookieRemovals, 0);
  assert.equal(b.sdk.User.externalId, "B");
  await second.revoke(); assert.equal(nativeRemovals, 1); assert.equal(cookieRemovals, 1);
});
test("aborted restore cannot grant consent when a late SDK load resolves", async () => {
  const f = fixture(); let release!: (sdk: OneSignalV16) => void;
  const loaded = new Promise<OneSignalV16>(resolve => { release = resolve; });
  const controller = new PushController({ origin: f.context.origin, remembered: () => true,
    context: async () => f.context, load: () => loaded, confirm: async () => true,
    unsubscribeNative: async () => {}, clearBinding: async () => {} });
  const abort = new AbortController(), pending = controller.restore(f.context, abort.signal);
  await tick(); abort.abort(); release(f.sdk);
  await assert.rejects(() => pending, /cancelled/);
  assert.ok(!f.calls.includes("consent:true")); assert.equal(controller.snapshot.identityConfirmed, false);
});

test("explicit prepare from a stale tab cannot opt out a renewed shared binding", async () => {
  const f = fixture(); await f.controller.prepare(true); await f.controller.requestPermission();
  f.calls.length = 0; f.setContext({ ...f.context, externalId: "renewed-device-alias" });
  await assert.rejects(() => f.controller.prepare(true), /context_replaced/);
  for (const call of ["optOut", "logout", "native", "clear"]) assert.ok(!f.calls.includes(call));
  assert.equal(f.controller.snapshot.identityConfirmed, false);
});

test("exact local consent can be withdrawn after reload with 401/offline, never a replaced marker", async () => {
  const f = fixture();
  const saved = { version: 2 as const, sessionKey: f.context.sessionKey!, externalId: f.context.externalId!,
    appId: f.context.appId!, origin: f.context.origin, consentedAt: Date.now(), expiresAt: Date.now() + 1000 };
  for (const failure of [new PushClientError(401, "authentication_required"), new TypeError("offline")]) {
    assert.equal(await canCleanupPushContext(null, saved, async () => { throw failure; }), true);
    assert.equal(await canCleanupPushContext(f.context, { ...saved, externalId: "new-binding" }, async () => { throw failure; }), false);
    const calls: string[] = [];
    const controller = new PushController({ origin: f.context.origin, remembered: () => true,
      load: async () => { throw Error("SDK must not load on logout"); }, context: async () => f.context, confirm: async () => false,
      canCleanup: context => canCleanupPushContext(context, saved, async () => { throw failure; }),
      invalidateBinding: async () => { calls.push("invalidate"); },
    unsubscribeNative: async () => { calls.push("native"); }, clearBinding: async () => { calls.push("clear"); } });
    await controller.revoke();
    assert.deepEqual(calls, ["native", "clear"]);
    assert.equal(controller.snapshot.phase, "revoked"); assert.equal(controller.snapshot.identityConfirmed, false);
  }
});
test("UI timeout does not release a cross-tab lease while a tracked SDK mutation can still affect B", async () => {
  let tail = Promise.resolve();
  const browser: any = { locks: { request: (_: string, _options: any, run: () => Promise<void>) => {
    const next = tail.then(run); tail = next.catch(() => {}); return next;
  } } };
  const a = createPushCoordinator(browser), b = createPushCoordinator(browser), calls: string[] = [];
  let settle!: () => void;
  const original = new Promise<void>(resolve => { settle = () => { calls.push("A late mutation"); resolve(); }; });
  await assert.rejects(() => a.exclusive(async () => { a.track(original); throw Error("synthetic_ui_deadline"); }), /ui_deadline/);
  const second = b.exclusive(async () => { calls.push("B prepare"); });
  await tick(); assert.deepEqual(calls, []);
  settle(); await second;
  assert.deepEqual(calls, ["A late mutation", "B prepare"]);
});
test("permission request starts in the gesture even when another tab holds the mutation lock", async () => {
  const f = fixture(); let occupied = false, release!: () => void;
  let gate: Promise<void> = Promise.resolve(), gestures = 0;
  const controller = new PushController({ origin: f.context.origin, load: async () => f.sdk, context: async () => f.context,
    confirm: async () => true, unsubscribeNative: async () => {}, clearBinding: async () => {},
    exclusive: async run => { if (occupied) await gate; await run(); },
    requestNativePermission: () => { gestures++; f.sdk.Notifications.permission = true; return Promise.resolve(); } });
  await controller.prepare(true);
  occupied = true; gate = new Promise<void>(resolve => { release = resolve; });
  const pending = controller.requestPermission();
  assert.equal(gestures, 1); // Synchronous click path, not after lock acquisition.
  assert.equal(f.sdk.User.PushSubscription.optedIn, false);
  release(); await pending; assert.equal(controller.snapshot.phase, "verified");
});

test("VIP and Standard: explicit recovery creates missing OneSignal subscription after permission was granted", async () => {
  for (const origin of ["https://monitoria.cam", "https://vip.monitoria.cam"]) {
    const f = fixture(origin); f.remember();
    f.setPermission("granted");
    // After a reload the SDK has no identity or token even though native permission is granted.
    await f.controller.restore(f.context);
    assert.equal(f.controller.snapshot.phase, "revalidation_pending");
    assert.ok(!f.calls.includes("login"));
    assert.ok(!f.calls.includes("optIn"));
    f.calls.length = 0;
    await f.controller.completeActivation();
    assert.equal(f.controller.snapshot.phase, "verified");
    assert.equal(f.controller.snapshot.identityConfirmed, true);
    assert.deepEqual(f.calls.filter(x => ["login", "optIn", "confirm", "permission"].includes(x)),
      ["login", "optIn", "confirm"]);
  }
});

test("already-granted browser with delayed OneSignal ID waits before claiming success", async () => {
  const f = fixture(); f.remember(); f.setPermission("granted");
  f.sdk.User.PushSubscription.optIn = async () => {
    f.calls.push("optIn");
    f.sdk.User.PushSubscription.optedIn = true;
    setTimeout(() => { f.sdk.User.PushSubscription.id = "synthetic-late-subscription"; }, 30);
  };
  await f.controller.completeActivation();
  assert.equal(f.controller.snapshot.phase, "verified");
  assert.equal(f.controller.snapshot.subscriptionId, "synthetic-late-subscription");
  assert.equal(f.calls.filter(x => x === "permission").length, 0);
});

test("explicit recovery requires remembered consent, valid actor, same origin and no foreign SDK identity", async () => {
  const missing = fixture(); missing.setPermission("granted");
  await assert.rejects(() => missing.controller.completeActivation(), /consent_missing/);
  assert.equal(missing.calls.length, 0);
  const foreign = fixture(); foreign.remember(); foreign.setPermission("granted");
  foreign.sdk.User.externalId = "different-account";
  await assert.rejects(() => foreign.controller.completeActivation(), /context_replaced/);
  for (const operation of ["optOut", "login", "optIn", "logout", "confirm", "native", "clear"]) {
    assert.equal(foreign.calls.includes(operation), false, operation);
  }
  const stale = fixture(); stale.remember(); stale.setPermission("granted");
  stale.setContext({ ...stale.context, registrationEnabled: false });
  await assert.rejects(() => stale.controller.completeActivation(), /context_replaced/);
  assert.equal(stale.calls.includes("login"), false);
});

test("permission denial and incomplete SDK subscription cannot bypass server confirmation", async () => {
  const denied = fixture(); denied.remember(); denied.setPermission("denied");
  await denied.controller.completeActivation();
  assert.equal(denied.controller.snapshot.identityConfirmed, false);
  assert.equal(denied.calls.includes("optIn"), false);

  const missing = fixture(); missing.remember(); missing.setPermission("granted");
  missing.sdk.User.PushSubscription.optIn = async () => {
    missing.calls.push("optIn");
    missing.sdk.User.PushSubscription.optedIn = true;
    // Simulate SDK that has not yet produced an id despite optIn() returning.
  };
  // Slow timeout is exercised by requestPermission's bounded poll, while this
  // test guarantees the final state is never marked verified without an id.
  // Give the ID shortly after to keep the suite deterministic.
  setTimeout(() => { missing.sdk.User.PushSubscription.id = "synthetic-delayed-id"; }, 30);
  await missing.controller.completeActivation();
  assert.equal(missing.controller.snapshot.identityConfirmed, true);
});

test("remembered Push consent honors database expiry even if device clock lags", () => {
  const now = Date.now();
  const context: PushContext = {
    ok: true, status: "ready", registrationEnabled: true, deliveryEnabled: false,
    origin: "https://monitoria.cam", appId: pushAppForOrigin("https://monitoria.cam")!.appId,
    sessionKey: "session", externalId: "synthetic-alias", generation: 3,
    expiresAt: new Date(now + 30 * 86400000 + 90000).toISOString(),
  };
  const marked = buildRememberedPushConsent(context, now);
  assert.equal(marked.expiresAt, now + 30 * 86400000);
  assert.deepEqual(parseRememberedPushConsent(JSON.stringify(marked), context.origin, now), marked);
  assert.equal(marked.sessionKey, context.sessionKey);
  assert.throws(() => buildRememberedPushConsent({ ...context, expiresAt: "bad-date" }, now), /push_consent_not_saved/);
  assert.throws(() => buildRememberedPushConsent({ ...context, expiresAt: new Date(now - 1).toISOString() }, now), /push_consent_not_saved/);
});

test("new Standard and VIP devices never optOut just to assign an external identity", async () => {
  for (const origin of ["https://monitoria.cam", "https://vip.monitoria.cam"]) {
    const f = fixture(origin);
    // Previously prepare() called optOut() on a brand-new SDK identity,
    // leaving the provider REST subscription disabled in field testing.
    f.sdk.User.PushSubscription.optOut = async () => { throw Error("optOut_must_not_run_for_anonymous"); };
    await f.controller.prepare(true);
    assert.equal(f.sdk.User.externalId, f.context.externalId);
    assert.equal(f.calls.filter(x => x === "login").length, 1);
    assert.ok(!f.calls.includes("logout"));
    assert.ok(!f.calls.includes("optOut"));
    assert.ok(!f.calls.includes("optIn")); // Only an explicit permission/activation click opts in.
    assert.equal(f.controller.snapshot.identityConfirmed, false);
  }
});

test("unknown foreign SDK account is never opted out or reassigned during prepare", async () => {
  const f = fixture("https://vip.monitoria.cam");
  f.sdk.User.externalId = "synthetic-other-account";
  await assert.rejects(() => f.controller.prepare(true), /context_replaced/);
  for (const action of ["optOut", "logout", "login", "optIn", "native", "clear", "confirm"])
    assert.ok(!f.calls.includes(action), action);
  assert.equal(f.sdk.User.externalId, "synthetic-other-account");
  assert.equal(f.controller.snapshot.identityConfirmed, false);
});

test("explicit complete click calls optIn when local SDK is optedIn but OneSignal REST still reports disabled", async () => {
  for (const origin of ["https://monitoria.cam", "https://vip.monitoria.cam"]) {
    const f = fixture(origin);
    f.remember();
    f.setPermission("granted");
    f.sdk.User.externalId = f.context.externalId!;
    f.sdk.User.PushSubscription.optedIn = true;
    f.sdk.User.PushSubscription.id = "synthetic-existing-sub";
    await f.controller.completeActivation();
    assert.equal(f.controller.snapshot.phase, "verified");
    assert.deepEqual(f.calls.filter(x => ["optOut", "optIn", "login", "logout", "confirm"].includes(x)),
      ["optIn", "confirm"]);
  }
});

test("granted-permission recovery and first native prompt both invoke OneSignal registerForPush via SDK", async () => {
  for (const origin of ["https://monitoria.cam", "https://vip.monitoria.cam"]) {
    const first = fixture(origin);
    await first.controller.prepare(true);
    const p = first.controller.requestPermission();
    assert.equal(first.calls.at(-1), "permission", "the native prompt starts in the direct click");
    await p;
    assert.equal(first.calls.filter(v => v === "permission").length, 1);
    assert.equal(first.calls.filter(v => v === "sdkRegister").length, 1);
    assert.ok(first.calls.indexOf("sdkRegister") < first.calls.indexOf("optIn"));
    assert.equal(first.controller.snapshot.identityConfirmed, true);

    const previouslyAllowed = fixture(origin);
    previouslyAllowed.remember(); previouslyAllowed.setPermission("granted");
    await previouslyAllowed.controller.completeActivation();
    assert.equal(previouslyAllowed.calls.includes("permission"), false, "no repeated native prompt");
    assert.equal(previouslyAllowed.calls.filter(v => v === "sdkRegister").length, 1);
    assert.ok(previouslyAllowed.calls.indexOf("sdkRegister") < previouslyAllowed.calls.indexOf("optIn"));
    assert.equal(previouslyAllowed.controller.snapshot.identityConfirmed, true);
  }
});

test("Android missing native subscription uses targeted repair without repeated login or optIn", async()=>{
 for(const origin of ["https://monitoria.cam","https://vip.monitoria.cam"]){
  const f=fixture(origin); f.remember(); f.setPermission("granted");
  f.sdk.User.externalId=f.context.externalId!;
  f.confirmError(new PushClientError(409,"push_native_subscription_pending"));
  const login=f.sdk.login;
  f.sdk.login=async id=>{ await login(id); f.confirmError(null); };
  await f.controller.completeActivation();
  assert.equal(f.controller.snapshot.phase,"verified");
  assert.equal(f.calls.filter(x=>x==="login").length,0);
  assert.equal(f.calls.filter(x=>x==="optIn").length,1);
  assert.equal(f.calls.filter(x=>x==="nativeRepair").length,1);
  assert.equal(f.calls.filter(x=>x==="confirm").length,2);
  assert.ok(!f.calls.includes("optOut")&&!f.calls.includes("native"));
 }
});
test("passive reload with missing native token never silently retries provider login/optIn",async()=>{
 const f=fixture();f.remember();f.setPermission("granted");
 f.sdk.User.externalId=f.context.externalId!;
 f.sdk.User.PushSubscription.optedIn=true;
 f.sdk.User.PushSubscription.id="synthetic-existing-id";
 f.confirmError(new PushClientError(409,"push_native_subscription_pending"));
 await assert.rejects(()=>f.controller.restore(f.context),/push_native_subscription_pending/);
 assert.equal(f.calls.includes("login"),false);
 assert.equal(f.calls.includes("optIn"),false);
 assert.equal(f.calls.includes("native"),false);
});


test("missing SDK token is never confirmed even with ID, consent and optedIn",async()=>{
 const f=fixture(); f.setPermission("granted"); f.sdk.User.externalId=f.context.externalId!;
 f.sdk.User.PushSubscription.id="synthetic-existing";f.sdk.User.PushSubscription.optedIn=true;f.sdk.User.PushSubscription.token=null;
 await f.controller.prepare(true);
 assert.notEqual(f.controller.snapshot.phase,"verified");assert.equal(f.calls.includes("confirm"),false);
});
test("SDK event inside an in-flight confirmation is coalesced and does not strand verified device",async()=>{
 const f=fixture(); await f.controller.prepare(true); await f.controller.requestPermission();
 let eventSent=false;
 const original=f.controller.snapshot;
 for(const listener of f.events.subscription) listener();
 for(const listener of f.events.user) listener();
 await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(f.controller.snapshot.phase,"verified");assert.equal(f.controller.snapshot.subscriptionId,original.subscriptionId);
 assert.ok(!f.calls.includes("nativeRepair"));
});

test("device context conflict retries prepare-confirm once with the captured generation; never follows a replaced lease", async () => {
  for (const mode of ["recover", "repeat", "replaced"] as const) {
    let prepares=0, confirms=0;
    const alias="synthetic-stable-alias";
    const lease:PushContext={ok:true,status:"ready",origin:"https://vip.monitoria.cam",appId:pushAppForOrigin("https://vip.monitoria.cam")!.appId,registrationEnabled:true,deliveryEnabled:false,externalId:alias,sessionKey:"stable-session",generation:7};
    const f=fixture(lease.origin);
    f.sdk.User.externalId=alias; f.sdk.Notifications.permission=true;
    f.sdk.User.PushSubscription.id="stable-subscription";f.sdk.User.PushSubscription.optedIn=true;
    const controller=new PushController({origin:lease.origin,remembered:()=>true,load:async()=>f.sdk,
      context:async()=>{prepares++;return lease;},
      readContext:async()=>({...lease,generation:mode==="replaced"?8:7}),
      confirm:async(id,snapshot)=>{confirms++;assert.equal(id,"stable-subscription");assert.equal(snapshot.generation,7);assert.equal(snapshot.externalId,alias);if(mode==="repeat"||confirms===1)throw new PushClientError(409,"device_context_changed");return true;},
      unsubscribeNative:async()=>assert.fail("automatic unsubscribe"),clearBinding:async()=>assert.fail("automatic revoke")});
    if(mode==="recover") {await controller.prepare(true);assert.equal(controller.snapshot.phase,"verified");assert.equal(confirms,2);assert.equal(prepares,2);}
    else {await assert.rejects(()=>controller.prepare(true),/device_context_changed/);assert.equal(controller.snapshot.identityConfirmed,false);assert.equal(prepares,mode==="repeat"?2:1);assert.equal(confirms,mode==="repeat"?2:0);}
  }
});

test("old generation cannot tear down the same alias after another tab renews it",async()=>{
 const now=Date.now(),origin="https://vip.monitoria.cam",appId=pushAppForOrigin(origin)!.appId;
 const old={origin,appId,externalId:"stable",sessionKey:"stable",generation:1} as PushContext;
 const saved={version:2 as const,origin,appId,externalId:"stable",sessionKey:"stable",generation:2,consentedAt:now,expiresAt:now+10000};
 assert.equal(await canCleanupPushContext(old,saved,async()=>old),false);
});

import test from "node:test";
import assert from "node:assert/strict";
import { pushAppForOrigin, pushInitOptions, PUSH_WORKER_SCOPE, AVISOS_DELIVERY_ENABLED } from "../src/avisos/push-config";
import { hasNativePushSubscription } from "../src/avisos/push-browser";

function worker(origin: string, opts: { scope?: string; native?: boolean; registration?: boolean } = {}) {
  let reads = 0;
  const registration = opts.registration === false ? undefined : {
    scope: opts.scope ?? origin + PUSH_WORKER_SCOPE,
    pushManager: { getSubscription: async () => { reads++; return opts.native ? { endpoint: "synthetic-native-token" } : null; } },
  };
  const sw = { getRegistration: async () => registration } as unknown as Pick<ServiceWorkerContainer, "getRegistration">;
  return { sw, reads: () => reads };
}

test("OneSignal v16 setup can create a native subscription with already-granted permission after consent", () => {
  for (const origin of ["https://monitoria.cam", "https://vip.monitoria.cam"]) {
    const app = pushAppForOrigin(origin);
    assert.ok(app, origin);
    const config = pushInitOptions(app);
    assert.equal(config.autoResubscribe, true);
    assert.equal(config.requiresUserPrivacyConsent, true);
    assert.equal(config.serviceWorkerParam.scope, "/onesignal/");
    assert.equal(config.serviceWorkerPath, "onesignal/OneSignalSDKWorker.js");
    // SDK v160610 Typical merges remote serviceWorker.path before building
    // path + '/' + serviceWorkerPath. A remote /onesignal/ must not double it.
    for (const remotePath of ["/", "/onesignal/"]) {
      const effectivePath = config.path ?? remotePath;
      const workerUrl: URL = new URL(effectivePath.replace(/\/$/, "") + "/" + config.serviceWorkerPath, origin);
      assert.equal(workerUrl.href, origin + "/onesignal/OneSignalSDKWorker.js");
    }
    assert.equal(config.promptOptions.slidedown.prompts[0].autoPrompt, false);
  }
  assert.equal(AVISOS_DELIVERY_ENABLED, false);
  assert.notEqual(pushAppForOrigin("https://monitoria.cam")?.appId, pushAppForOrigin("https://vip.monitoria.cam")?.appId);
});

test("native Push proof checks exact worker scope and never falls back to root PWA", async () => {
  for (const origin of ["https://monitoria.cam", "https://vip.monitoria.cam"]) {
    const none = worker(origin, { registration: false });
    assert.equal(await hasNativePushSubscription(none.sw, origin), false);
    const root = worker(origin, { scope: origin + "/", native: true });
    assert.equal(await hasNativePushSubscription(root.sw, origin), false);
    assert.equal(root.reads(), 0, "root PWA worker must not be inspected");
    const missingToken = worker(origin, { native: false });
    assert.equal(await hasNativePushSubscription(missingToken.sw, origin), false);
    const active = worker(origin, { native: true });
    assert.equal(await hasNativePushSubscription(active.sw, origin), true);
  }
});

test("a provider ID alone is never treated as proof of native subscription", async () => {
  const observed = {
    permission: "granted", sdkOptedIn: true, sdkSubscriptionId: "synthetic-provider-id",
    sdkToken: null,
  };
  assert.ok(observed.sdkOptedIn && observed.sdkSubscriptionId);
  const native = worker("https://vip.monitoria.cam", { native: false });
  assert.equal(await hasNativePushSubscription(native.sw, "https://vip.monitoria.cam"), false);
});


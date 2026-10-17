import test from "node:test";
import assert from "node:assert/strict";
import { pushBrowserEnvironment } from "../src/avisos/push-browser";

const chromeAndroid = "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
const chromeDesktop = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
test("push diagnostics classify only coarse browser family and platform", () => {
  assert.deepEqual(pushBrowserEnvironment({ userAgent: chromeAndroid, userAgentData: { brands: [{ brand: "Google Chrome" }, { brand: "Chromium" }] } }), { browserFamily: "chrome", platform: "android" });
  assert.deepEqual(pushBrowserEnvironment({ userAgent: chromeAndroid, brave: {}, userAgentData: { brands: [{ brand: "Brave" }, { brand: "Chromium" }] } }), { browserFamily: "brave", platform: "android" });
  assert.deepEqual(pushBrowserEnvironment({ userAgent: chromeDesktop + " Edg/141.0.0.0", userAgentData: { brands: [{ brand: "Microsoft Edge" }, { brand: "Chromium" }] } }), { browserFamily: "edge", platform: "desktop" });
  assert.deepEqual(pushBrowserEnvironment({ userAgent: chromeDesktop, userAgentData: { brands: [{ brand: "Chromium" }] } }), { browserFamily: "chromium", platform: "desktop" });
  assert.deepEqual(pushBrowserEnvironment({ userAgent: "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36" }), { browserFamily: "samsung", platform: "android" });
  assert.deepEqual(pushBrowserEnvironment({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" }), { browserFamily: "safari", platform: "ios" });
  assert.deepEqual(pushBrowserEnvironment({ userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0" }), { browserFamily: "firefox", platform: "desktop" });
});
test("largest push diagnostic body stays under the route's 600 byte limit", () => {
  const body = JSON.stringify({ state: "subscription_missing", workerActive: true, workerScriptMatch: true, nativePermission: "granted",
    sdkTokenPresent: false, sdkSubscriptionPresent: true, sdkOptedIn: true, sdkPermission: true, browserPermission: "granted", standalone: false,
    browserFamily: "chromium", platform: "desktop", nativeErrorName: "InvalidAccessError", nativeReason: "service_not_available",
    recoveryFailure: "push_native_registration_unavailable" });
  assert.ok(Buffer.byteLength(body) < 600, String(Buffer.byteLength(body)));
});

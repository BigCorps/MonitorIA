import { PUSH_SDK_URL, PUSH_WORKER_SCOPE, pushAppForOrigin, pushInitOptions } from "./push-config";
import { PushController } from "./push-controller";
import type { OneSignalV16, PushContext } from "./push-types";

type PushWindow = Window & {
  OneSignalDeferred?: { push(callback: (sdk: OneSignalV16) => Promise<void>): unknown };
  __monitoriaPushSdk?: Promise<OneSignalV16>;
  __monitoriaPushController?: PushController;
};
export const PUSH_CONTEXT_STORAGE_KEY = "monitoria.push.context.v1";
export const PUSH_CONTEXT_EVENT = "monitoria:push-context";
export function savedPushSessionKey(): string | null {
  try { return window.localStorage.getItem(PUSH_CONTEXT_STORAGE_KEY); } catch { return null; }
}
const scriptId = "monitoria-onesignal-v16";
/** Single-flight belongs to the browser window, including StrictMode/remount/HMR. Failed init requires reload. */
export function loadPushSdk(win: PushWindow = window) {
  if (win.__monitoriaPushSdk) return win.__monitoriaPushSdk;
  const app = pushAppForOrigin(win.location.origin);
  if (!app || !win.isSecureContext) return Promise.reject(new Error("push_origin_unavailable"));
  win.__monitoriaPushSdk = new Promise<OneSignalV16>((resolve, reject) => {
    let closed = false;
    const timeout = win.setTimeout(() => { closed = true; reject(new Error("push_sdk_timeout")); }, 12000);
    const fail = () => { closed = true; win.clearTimeout(timeout); reject(new Error("push_sdk_unavailable")); };
    // Another integration must not initialize an unknown SDK instance a second time.
    if (win.document.getElementById(scriptId) || win.document.querySelector('script[src*="cdn.onesignal.com/"]')) { fail(); return; }
    win.OneSignalDeferred = win.OneSignalDeferred ?? [] as Array<(sdk: OneSignalV16) => Promise<void>>;
    win.OneSignalDeferred.push(async sdk => {
      if (closed) return;
      try {
        await sdk.setConsentRequired(true);
        await sdk.setConsentGiven(false);
        await sdk.init(pushInitOptions(app));
        if (closed) return;
        closed = true; win.clearTimeout(timeout); resolve(sdk);
      } catch { fail(); }
    });
    const script = win.document.createElement("script");
    script.id = scriptId; script.src = PUSH_SDK_URL; script.defer = true;
    script.onerror = fail;
    win.document.head.appendChild(script);
  });
  return win.__monitoriaPushSdk;
}
export function pushSupported() {
  return typeof window !== "undefined" && window.isSecureContext && "Notification" in window &&
    "serviceWorker" in navigator && "PushManager" in window;
}
/** getRegistration can return a root PWA worker. Never unsubscribe/unregister it. */
export async function unsubscribeOwnWorker(serviceWorker: ServiceWorkerContainer, origin: string) {
  const scope = new URL(PUSH_WORKER_SCOPE, origin).href;
  const registration = await serviceWorker.getRegistration(scope);
  if (!registration || registration.scope !== scope) return;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription && !await subscription.unsubscribe()) throw new Error("push_native_unsubscribe_failed");
  // Keep the worker; removing a registration is unnecessary and would risk PWA/TWA compatibility.
}
async function jsonRequest(body?: unknown, signal?: AbortSignal) {
  const response = await fetch("/api/avisos/push", { method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", signal: signal ?? AbortSignal.timeout(7000),
    headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json();
  if (!response.ok || data.ok !== true) throw new Error("push_configuration_unavailable");
  return data;
}
export async function readPushContext(signal?: AbortSignal): Promise<PushContext> { return jsonRequest(undefined, signal); }
export function browserPushController() {
  const win = window as PushWindow;
  if (!win.__monitoriaPushController) win.__monitoriaPushController = new PushController({
    origin: win.location.origin,
    load: () => loadPushSdk(win),
    context: async () => {
      const context = await jsonRequest({ action: "prepare", consent: true });
      if (typeof context.sessionKey === "string") {
        try { win.localStorage.setItem(PUSH_CONTEXT_STORAGE_KEY, context.sessionKey); } catch {}
        win.dispatchEvent(new Event(PUSH_CONTEXT_EVENT));
      }
      return context;
    },
    confirm: async subscriptionId => (await jsonRequest({ action: "confirm", subscriptionId })).confirmed === true,
    unsubscribeNative: () => "serviceWorker" in navigator ? unsubscribeOwnWorker(navigator.serviceWorker, win.location.origin) : Promise.resolve(),
    clearBinding: async () => {
      const response = await fetch("/api/avisos/push", { method: "DELETE", credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("push_local_binding_not_cleared");
      try { win.localStorage.removeItem(PUSH_CONTEXT_STORAGE_KEY); } catch {}
    },
  });
  return win.__monitoriaPushController;
}
export async function revokeBrowserPush() {
  // Also works after reload, with no SDK network load, through the exact scoped native registration.
  await browserPushController().revoke();
}

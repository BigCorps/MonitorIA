import { PUSH_SDK_URL, PUSH_WORKER_PATH, PUSH_WORKER_SCOPE, pushAppForOrigin, pushInitOptions } from "./push-config";
import { PushController } from "./push-controller";
import { recoverNativeSubscription, NativePushRecoveryError } from "./native-recovery";
import { PushClientError, type OneSignalV16, type PushContext, type PushPermission } from "./push-types";

type PushWindow = Window & {
  OneSignalDeferred?: { push(callback: (sdk: OneSignalV16) => Promise<void>): unknown };
  __monitoriaPushSdk?: Promise<OneSignalV16>;
  __monitoriaPushController?: PushController;
};
export const PUSH_CONTEXT_STORAGE_KEY = "monitoria.push.context.v1";
export const PUSH_CONTEXT_EVENT = "monitoria:push-context";
export type RememberedPushConsent = {
  version: 2; sessionKey: string; externalId: string; appId: string; origin: string;
  consentedAt: number; expiresAt: number; generation?: number;
};
export function parseRememberedPushConsent(raw: string | null, origin: string, now = Date.now()): RememberedPushConsent | null {
  try {
    const value = JSON.parse(raw ?? "null");
    if (!value || value.version !== 2 || value.origin !== origin ||
      value.appId !== pushAppForOrigin(value.origin)?.appId ||
      typeof value.sessionKey !== "string" || !value.sessionKey || typeof value.externalId !== "string" || !value.externalId ||
      !Number.isFinite(value.consentedAt) || !Number.isFinite(value.expiresAt) ||
      value.consentedAt > now || value.expiresAt <= now || value.expiresAt <= value.consentedAt ||
      value.expiresAt - value.consentedAt > 30 * 86400000) return null;
    return value;
  } catch { return null; }
}
/** Convert the server's authoritative expiry into a locally bounded consent marker.
 * Browser clock may be a little behind the DB clock, but a marker never extends
 * the server's lease and every subsequent read is revalidated server-side. */
export function buildRememberedPushConsent(context: PushContext, now = Date.now()): RememberedPushConsent {
  const serverExpiry = Date.parse(context.expiresAt ?? "");
  if (!Number.isFinite(serverExpiry) || serverExpiry <= now || !context.sessionKey || !context.externalId || !context.appId)
    throw Error("push_consent_not_saved");
  return {
    version: 2, sessionKey: context.sessionKey, externalId: context.externalId,
    origin: context.origin, appId: context.appId, generation: context.generation,
    consentedAt: now, expiresAt: Math.min(serverExpiry, now + 30 * 86400000),
  };
}
export function rememberedPushConsent(): RememberedPushConsent | null {
  try { return parseRememberedPushConsent(window.localStorage.getItem(PUSH_CONTEXT_STORAGE_KEY), window.location.origin); } catch { return null; }
}
export function savedPushSessionKey(): string | null { return rememberedPushConsent()?.sessionKey ?? null; }
export function browserPushPermission(): PushPermission {
  return pushSupported() ? Notification.permission : "unsupported";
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
/** Native PushManager is authoritative: OneSignal optedIn / ID may reflect only
 * an unverified server-side record. Never inspect or touch root PWA workers. */
export async function hasNativePushSubscription(serviceWorker: Pick<ServiceWorkerContainer, "getRegistration">, origin: string) {
  const scope = new URL(PUSH_WORKER_SCOPE, origin).href;
  const registration = await serviceWorker.getRegistration(scope);
  if (!registration || registration.scope !== scope) return false;
  return Boolean(await registration.pushManager.getSubscription());
}

/** Read-only native diagnostics. Never inspect or alter the root PWA/TWA worker. */
export async function nativePushState(
 worker: Pick<ServiceWorkerContainer,"getRegistration">,
 origin:string,
):Promise<"worker_missing"|"subscription_missing"|"subscribed"|"worker_query_failed"> {
 try{
  const scope=new URL(PUSH_WORKER_SCOPE,origin).href;
  const registration=await worker.getRegistration(scope);
  if(!registration || registration.scope!==scope)return "worker_missing";
  return (await registration.pushManager.getSubscription())?"subscribed":"subscription_missing";
 }catch{return "worker_query_failed";}
}
/** Observe exact OneSignal scope only; never inspect or mutate root PWA PushManager. */
export async function nativePushWorkerHealth(
 worker: Pick<ServiceWorkerContainer,"getRegistration">,
 origin:string,
):Promise<{workerActive:boolean;workerScriptMatch:boolean;nativePermission:"granted"|"denied"|"prompt"|"unknown"}> {
 try {
  const scope=new URL(PUSH_WORKER_SCOPE,origin).href;
  const registration=await worker.getRegistration(scope);
  if (!registration || registration.scope!==scope)
   return {workerActive:false,workerScriptMatch:false,nativePermission:"unknown"};
  const active=registration.active;
  let nativePermission:"granted"|"denied"|"prompt"|"unknown"="unknown";
  try {
   const value=await registration.pushManager.permissionState({userVisibleOnly:true});
   if(value==="granted"||value==="denied"||value==="prompt")nativePermission=value;
  }catch{}
  return {
   workerActive:Boolean(active && active.state==="activated"),
   workerScriptMatch:Boolean(active?.scriptURL && new URL(active.scriptURL).pathname===PUSH_WORKER_PATH),
   nativePermission,
  };
 }catch{return {workerActive:false,workerScriptMatch:false,nativePermission:"unknown"};}
}
export type PushBrowserFamily = "chrome"|"edge"|"brave"|"opera"|"samsung"|"chromium"|"firefox"|"safari"|"other";
/** Coarse family/platform only: native "push service error" depends on the browser's
 * own push service (e.g. Brave or Android without Google services). Never send the UA. */
export function pushBrowserEnvironment(nav: { userAgent: string; brave?: unknown; userAgentData?: { brands?: Array<{ brand: string }>; mobile?: boolean } }):
 { browserFamily: PushBrowserFamily; platform: "android"|"ios"|"desktop" } {
 const ua = nav.userAgent;
 const brands = (nav.userAgentData?.brands ?? []).map(item => item.brand);
 const browserFamily: PushBrowserFamily = nav.brave ? "brave"
  : brands.includes("Microsoft Edge") || /\bEdg(A|iOS)?\//.test(ua) ? "edge"
  : brands.includes("Opera") || /\bOPR\//.test(ua) ? "opera"
  : /SamsungBrowser\//.test(ua) ? "samsung"
  : brands.includes("Google Chrome") || /\b(Chrome|CriOS)\//.test(ua) && brands.length === 0 ? "chrome"
  : brands.includes("Chromium") ? "chromium"
  : /\b(Firefox|FxiOS)\//.test(ua) ? "firefox"
  : /Safari\//.test(ua) ? "safari" : "other";
 const platform = /Android/i.test(ua) ? "android" : /iPhone|iPad|iPod/i.test(ua) ? "ios" : "desktop";
 return { browserFamily, platform };
}
async function reportPushNativeFailure(worker:ServiceWorkerContainer,origin:string,sdk:OneSignalV16|null,recoveryFailure?:string,nativeError?:NativePushRecoveryError){
 const state=await nativePushState(worker,origin);
 const health=await nativePushWorkerHealth(worker,origin);
 // Record only booleans about SDK/native readiness and app display mode.
 // Never transmit raw OneSignal token, subscription ID, endpoint or user data.
 const diagnostics={
  state,
  ...health,
  sdkTokenPresent:Boolean(sdk?.User.PushSubscription.token),
  sdkSubscriptionPresent:Boolean(sdk?.User.PushSubscription.id),
  sdkOptedIn:sdk?.User.PushSubscription.optedIn===true,
  sdkPermission:sdk?.Notifications.permission===true,
  browserPermission:Notification.permission,
  standalone:window.matchMedia("(display-mode: standalone)").matches,
  ...pushBrowserEnvironment(navigator as Navigator & { brave?: unknown; userAgentData?: { brands?: Array<{ brand: string }> } }),
  ...(nativeError ? {nativeErrorName:nativeError.nativeErrorName,nativeReason:nativeError.nativeReason} : {}),
  ...(recoveryFailure && /^(push_native_service_unavailable|push_native_permission_blocked|push_native_configuration_invalid|push_native_registration_unavailable|push_worker_not_ready)$/.test(recoveryFailure) ? { recoveryFailure } : {}),
 };
 await fetch("/api/avisos/push-native-diagnostic",{
  method:"POST",credentials:"same-origin",cache:"no-store",
  headers:{"Content-Type":"application/json"},
  body:JSON.stringify(diagnostics),signal:AbortSignal.timeout(3500)
 }).catch(()=>{});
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
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok !== true) throw new PushClientError(response.status, typeof data?.error === "string" ? data.error : "push_configuration_unavailable");
  return data;
}
export async function readPushContext(signal?: AbortSignal): Promise<PushContext> { return jsonRequest(undefined, signal); }
/** UI deadlines must NOT release exclusivity while a shared SDK/native/cookie mutation
 * can still complete later. Keep the underlying lock until all tracked calls settle. */
export function createPushCoordinator(browser: Pick<Navigator, "locks">) {
  const mutations = new Set<Promise<unknown>>();
  const track = (pending: Promise<unknown>) => {
    mutations.add(pending);
    void pending.finally(() => { mutations.delete(pending); }).catch(() => {});
    return pending;
  };
  const exclusive = (operation: () => Promise<void>): Promise<void> => {
    if (!browser.locks?.request) return Promise.reject(Error("push_coordination_unavailable"));
    return new Promise<void>((resolve, reject) => {
      void browser.locks.request("monitoria.push.context.v2", { mode: "exclusive", signal: AbortSignal.timeout(15000) }, async () => {
        try { await operation(); resolve(); }
        catch (error) { reject(error); }
        finally { await Promise.allSettled([...mutations]); }
      }).catch(reject);
    });
  };
  return { track, exclusive };
}
export function withPushContextLock(browser: Pick<Navigator, "locks">, operation: () => Promise<void>) {
  return createPushCoordinator(browser).exclusive(operation);
}
export async function canCleanupPushContext(context: PushContext | null, saved: RememberedPushConsent | null, read: () => Promise<PushContext>) {
  const expected = context ?? saved;
  if (!expected?.externalId) return false;
  // A newer marker is proof of another binding. Never touch its shared worker.
  if (saved && (saved.externalId !== expected.externalId || saved.sessionKey !== expected.sessionKey ||
    saved.appId !== expected.appId || saved.origin !== expected.origin ||
    saved.generation !== expected.generation)) return false;
  try {
    const fresh = await read();
    if (fresh.externalId === expected.externalId && fresh.generation !== expected.generation) return false;
    if (fresh.externalId === expected.externalId && fresh.sessionKey === expected.sessionKey &&
      fresh.appId === expected.appId && fresh.origin === expected.origin) return true;
    // GET under another Auth identity derives another alias but does not create
    // a subscription. Only our exact unchanged local marker permits local cleanup.
    return Boolean(saved && saved.externalId === expected.externalId && saved.sessionKey === expected.sessionKey);
  } catch {
    // Expired/offline Auth must not block withdrawal of this exact local consent.
    // No backend/provider revocation is inferred from this fallback.
    return Boolean(saved && saved.externalId === expected.externalId && saved.sessionKey === expected.sessionKey);
  }
}
export function browserPushController() {
  const win = window as PushWindow;
  if (!win.__monitoriaPushController) {
    const coordinator = createPushCoordinator(navigator);
    win.__monitoriaPushController = new PushController({
    origin: win.location.origin,
    load: () => loadPushSdk(win),
    permission: browserPushPermission,
    remembered: () => rememberedPushConsent() !== null,
    rememberedContext: context => {
      const saved = rememberedPushConsent();
      return Boolean(saved && saved.sessionKey === context.sessionKey && saved.externalId === context.externalId && saved.appId === context.appId && saved.origin === context.origin);
    },
    readContext: () => readPushContext(),
    // Serialize shared worker/cookie/provider mutations across same-origin tabs.
    // Without Web Locks, fail closed instead of racing device ownership.
    exclusive: coordinator.exclusive,
    track: coordinator.track,
    trace: (stage, fields) => {
      // Never include aliases, IDs, cookies, session material or provider data.
      console.info("avisos_push_stage", { variant: pushAppForOrigin(win.location.origin)?.variant, stage, ...fields });
    },
    requestNativePermission: () => Notification.requestPermission(),
    recoverNative: async () => {
      if (Notification.permission !== "granted" || !rememberedPushConsent()) throw Error("push_consent_missing");
      const response = await fetch("/api/avisos/push-native-recovery", { method: "POST", credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(7000) });
      if (response.status === 429) throw Error("push_recovery_rate_limited");
      if (!response.ok) throw Error("push_provider_configuration_unavailable");
      const config = await response.json() as { appId: string; origin: string; vapidPublicKey: string };
      try { await recoverNativeSubscription(navigator.serviceWorker, win.location.origin, config); }
      catch (error) {
        await reportPushNativeFailure(navigator.serviceWorker, win.location.origin, await win.__monitoriaPushSdk?.catch(() => null) ?? null, error instanceof Error ? error.message : undefined, error instanceof NativePushRecoveryError ? error : undefined);
        throw error;
      }
    },
    canCleanup: context => canCleanupPushContext(context, rememberedPushConsent(), readPushContext),
    forgetConsent: context => {
      const saved = rememberedPushConsent();
      if (saved && (!context || saved.externalId === context.externalId && saved.sessionKey === context.sessionKey &&
          saved.generation === context.generation && saved.appId === context.appId && saved.origin === context.origin)) {
        try { win.localStorage.removeItem(PUSH_CONTEXT_STORAGE_KEY); } catch {}
      }
    },
    context: async () => {
      const context = await jsonRequest({ action: "prepare", consent: true });
      if (context.registrationEnabled && typeof context.sessionKey === "string" && typeof context.externalId === "string") {
        const consent = buildRememberedPushConsent(context);
        try {
          win.localStorage.setItem(PUSH_CONTEXT_STORAGE_KEY, JSON.stringify(consent));
          const stored = parseRememberedPushConsent(win.localStorage.getItem(PUSH_CONTEXT_STORAGE_KEY), win.location.origin);
          if (!stored || stored.sessionKey !== context.sessionKey || stored.externalId !== context.externalId)
            throw Error("push_consent_not_saved");
        } catch { throw Error("push_consent_not_saved"); }
        win.dispatchEvent(new Event(PUSH_CONTEXT_EVENT));
      }
      return context;
    },
    confirm: async (subscriptionId, context) => {
      // The SDK's local optedIn and subscription ID can both be truthy with no
      // browser push token (observed on VIP and Standard). Never claim success
      // or query OneSignal for a token-less record.
      let nativeReady = false;
      if ("serviceWorker" in navigator) {
        for (let attempt = 0; attempt < 16; attempt++) {
          nativeReady = await hasNativePushSubscription(navigator.serviceWorker, win.location.origin);
          if (nativeReady) break;
          await new Promise<void>(resolve => win.setTimeout(resolve, 250));
        }
      }
      if (!nativeReady) {
        if("serviceWorker" in navigator)await reportPushNativeFailure(navigator.serviceWorker,win.location.origin,await win.__monitoriaPushSdk?.catch(()=>null)??null);
        throw new PushClientError(409, "push_native_subscription_pending");
      }
      const receipt = await jsonRequest({ action: "confirm", subscriptionId, generation: context.generation });
      return receipt.confirmed === true && receipt.persisted === true;
    },
    unsubscribeNative: () => "serviceWorker" in navigator ? unsubscribeOwnWorker(navigator.serviceWorker, win.location.origin) : Promise.resolve(),
    invalidateBinding: async (context, expectedKey) => {
      const saved = rememberedPushConsent();
      const expected = context ?? saved;
      if (!expected?.externalId || !expected.generation ||
          expectedKey && expected.sessionKey !== expectedKey ||
          saved && (saved.externalId !== expected.externalId || saved.generation !== expected.generation)) return;
      // Authenticated identity replacement closes only this captured old lease.
      // Server checks alias + cookie + generation against an active binding.
      const response = await fetch("/api/avisos/push", { method: "DELETE", headers: {
        "x-monitoria-push-generation": String(expected.generation),
        "x-monitoria-push-alias": expected.externalId,
        "x-monitoria-push-reason": "account_change",
      }, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw Error("push_context_invalidation_unavailable");
    },
    clearBinding: async (context, reason = "manual") => {
      const saved = rememberedPushConsent(), expected = context ?? saved;
      const generation = expected?.generation;
      // Remove local consent even when the network is down; this is NOT backend revocation.
      if (!saved || !expected || saved.externalId === expected.externalId && saved.generation === expected.generation) {
        try { win.localStorage.removeItem(PUSH_CONTEXT_STORAGE_KEY); } catch {}
      }
      const response = await fetch("/api/avisos/push", { method: "DELETE", headers: {
        ...(generation ? {"x-monitoria-push-generation":String(generation)} : {}),
        "x-monitoria-push-reason": reason,
      }, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("push_local_binding_not_cleared");
    },
    });
  }
  return win.__monitoriaPushController;
}
export async function revokeBrowserPush() {
  // Also works after reload, with no SDK network load, through the exact scoped native registration.
  await browserPushController().revoke();
}

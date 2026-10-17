import { PUSH_WORKER_PATH, PUSH_WORKER_SCOPE, pushAppForOrigin } from "./push-config";

export class NativePushRecoveryError extends Error {
  constructor(message: string, public readonly nativeErrorName: string, public readonly nativeReason: string) { super(message); }
}
/** Bounded categories only. Never log raw DOM messages, URLs or endpoints. */
export function nativePushFailure(error: unknown) {
  const value = error && typeof error === "object" ? error as {name?:unknown;message?:unknown} : {};
  const name = typeof value.name === "string" && ["AbortError","NetworkError","NotAllowedError","InvalidAccessError","InvalidStateError"].includes(value.name) ? value.name : "Unknown";
  const message = typeof value.message === "string" ? value.message.toLowerCase() : "";
  const reason = message.includes("registration limit") || message.includes("limit has been reached") ? "registration_limit"
    : message.includes("push service not available") ? "service_not_available"
    : message.includes("push service error") ? "service_error"
    : message.includes("different applicationserverkey") ? "key_mismatch"
    : name === "NetworkError" ? "network_error" : name === "NotAllowedError" ? "permission_denied" : "unknown";
  const category = ["AbortError","NetworkError"].includes(name) ? "push_native_service_unavailable"
    : name === "NotAllowedError" ? "push_native_permission_blocked"
    : ["InvalidAccessError","InvalidStateError"].includes(name) ? "push_native_configuration_invalid" : "push_native_registration_unavailable";
  return new NativePushRecoveryError(category,name,reason);
}

/** Public OneSignal Web configuration, never a REST key or delivery credential. */
export function nativeRecoveryConfig(value: unknown, origin: string) {
  const app = pushAppForOrigin(origin);
  if (!app || !value || typeof value !== "object") throw Error("push_provider_configuration_unavailable");
  const v = value as { success?: boolean; app_id?: string; config?: { origin?: string; vapid_public_key?: string } };
  const key = v.config?.vapid_public_key;
  if (v.success !== true || v.app_id !== app.appId || v.config?.origin !== origin ||
      typeof key !== "string" || !/^[A-Za-z0-9_-]{87}=?$/.test(key)) throw Error("push_provider_configuration_unavailable");
  return { appId: app.appId, origin, vapidPublicKey: key };
}
export function publicConfigBody(raw: string) {
  if (raw.length > 65536) throw Error("push_provider_configuration_unavailable");
  const text = raw.trim();
  // OneSignal's live JSONP response includes this fixed anti-hijacking prefix.
  // Accept only its exact callback wrapper; never evaluate provider JavaScript.
  const match = text.match(/^(?:\/\*\*\/)?\s*monitoriaNativeRecovery\(([\s\S]*)\);?$/);
  return JSON.parse(match ? match[1] : text) as unknown;
}
/** The explicit recovery click creates only a missing subscription on the exact
 * OneSignal worker. Healthy subscriptions and the root PWA are never touched.
 * A native DOMException is preserved as a bounded category, not its raw message. */
export async function recoverNativeSubscription(
  worker: Pick<ServiceWorkerContainer, "getRegistration">,
  origin: string,
  config: { appId: string; origin: string; vapidPublicKey: string },
) {
  const app = pushAppForOrigin(origin);
  if (!app || config.appId !== app.appId || config.origin !== origin || !/^[A-Za-z0-9_-]{87}=?$/.test(config.vapidPublicKey)) throw Error("push_provider_configuration_unavailable");
  const scope = new URL(PUSH_WORKER_SCOPE, origin).href;
  const registration = await worker.getRegistration(scope);
  if (!registration || registration.scope !== scope || registration.active?.state !== "activated" ||
      new URL(registration.active.scriptURL).origin !== origin || new URL(registration.active.scriptURL).pathname !== PUSH_WORKER_PATH) throw Error("push_worker_not_ready");
  const existing = await registration.pushManager.getSubscription();
  if (existing) return "existing" as const;
  const encoded = config.vapidPublicKey.replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "=")), c => c.charCodeAt(0));
  if (bytes.length !== 65 || bytes[0] !== 4) throw Error("push_provider_configuration_unavailable");
  try {
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes.buffer });
    if (!subscription || !subscription.endpoint) throw Error("push_native_registration_unavailable");
    return "created" as const;
  } catch (error) {
    throw nativePushFailure(error);
  }
}

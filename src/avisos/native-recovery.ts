import { PUSH_WORKER_PATH, PUSH_WORKER_SCOPE, pushAppForOrigin } from "./push-config";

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
    const name = error && typeof error === "object" && "name" in error ? error.name : "";
    if (name === "AbortError" || name === "NetworkError") throw Error("push_native_service_unavailable");
    if (name === "NotAllowedError") throw Error("push_native_permission_blocked");
    if (name === "InvalidAccessError" || name === "InvalidStateError") throw Error("push_native_configuration_invalid");
    throw Error("push_native_registration_unavailable");
  }
}

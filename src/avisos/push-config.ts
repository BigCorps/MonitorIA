import { appConfig } from "../lib/app-config";
import { vipConfig } from "../vip/config";

export const PUSH_SDK_URL = "https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js";
export const PUSH_WORKER_PATH = "/onesignal/OneSignalSDKWorker.js";
export const PUSH_WORKER_SCOPE = "/onesignal/";
// No sender, queue, campaign or dispatch route exists in phase 1.
export const AVISOS_DELIVERY_ENABLED = false as const;
export const FUTURE_AVISO_CHANNELS = ["push", "sms", "whatsapp"] as const;
export type AvisoChannel = typeof FUTURE_AVISO_CHANNELS[number];
export type PushApp = { variant: "standard" | "vip"; origin: string; appId: string };
const APPS: readonly PushApp[] = [
  { variant: "standard", origin: appConfig.url, appId: "1cb0d906-83af-45b4-9763-38e4cc01cf4e" },
  { variant: "vip", origin: vipConfig.url, appId: "6857c8d2-8ed4-407c-962c-5ed295cebddd" },
];
/** Exact browser origin only. Plans, forwarded headers and Preview aliases cannot choose an app. */
export function pushAppForOrigin(origin: string): PushApp | null {
  return APPS.find(app => app.origin === origin) ?? null;
}
export function pushInitOptions(app: PushApp) {
  return {
    appId: app.appId,
    // Typical otherwise prepends its remote /onesignal/ path a second time.
    // Keep the same worker URL for Custom and dashboard-managed integrations.
    path: "/",
    serviceWorkerPath: PUSH_WORKER_PATH.slice(1),
    serviceWorkerParam: { scope: PUSH_WORKER_SCOPE },
    serviceWorkerOverrideForTypical: true,
    requiresUserPrivacyConsent: true,
    notifyButton: { enable: false },
    welcomeNotification: { disable: true },
    // The SDK v16 only creates a native Web Push subscription from the
    // resubscribe/permission registration path. optIn() alone can leave
    // optedIn=true with a OneSignal ID but no PushManager subscription.
    // This SDK is loaded only after explicit consent or a remembered,
    // server-validated consent; dispatch remains independently OFF.
    autoResubscribe: true,
    promptOptions: { slidedown: { prompts: [{ type: "push", autoPrompt: false }] } },
  };
}


import { pushAppForOrigin } from "./push-config";
import { PushClientError, type OneSignalV16, type PushContext, type PushState, type PushPermission } from "./push-types";

export type PushDependencies = {
  origin: string;
  load: () => Promise<OneSignalV16>;
  context: () => Promise<PushContext>;
  readContext?: () => Promise<PushContext>;
  permission?: () => PushPermission;
  remembered?: () => boolean;
  rememberedContext?: (context: PushContext) => boolean;
  confirm: (subscriptionId: string, context: PushContext) => Promise<boolean>;
  unsubscribeNative: () => Promise<void>;
  clearBinding: (context?: PushContext | null, reason?: "manual" | "logout") => Promise<void>;
  invalidateBinding?: (context: PushContext | null, expectedKey?: string) => Promise<void>;
  trace?: (stage: "prepare_ok" | "permission" | "subscription" | "confirm_ok" | "confirm_error" | "revoke", fields: { permission?: PushPermission; subscriptionPresent?: boolean; code?: string; reason?: string }) => void;
  exclusive?: (operation: () => Promise<void>) => Promise<void>;
  canCleanup?: (context: PushContext | null) => Promise<boolean>;
  forgetConsent?: (context: PushContext | null) => void;
  track?: (operation: Promise<unknown>) => Promise<unknown>;
  requestNativePermission?: () => Promise<unknown>;
  recoverNative?: () => Promise<void>;
};
const initial = (permission: PushPermission = "default"): PushState =>
  ({ phase: "idle", permission, optedIn: false, subscriptionId: null, identityConfirmed: false });
export function definitivePushFailure(error: unknown) {
  return error instanceof PushClientError && (error.status === 401 || error.status === 403 || error.code === "push_context_missing") ||
    error instanceof Error && error.message === "push_identity_changed";
}
async function bounded(operation: () => Promise<unknown>, ms = 2500) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([operation(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error("push_cleanup_timeout")), ms); })]); }
  finally { if (timer) clearTimeout(timer); }
}
export class PushController {
  private sdk: OneSignalV16 | null = null;
  private context: PushContext | null = null;
  private epoch = 0;
  private needsReload = false;
  private pending: Promise<void> | null = null;
  private revoking: Promise<void> | null = null;
  private recheckRequested = false;
  private listeners = new Set<() => void>();
  private value: PushState;
  constructor(private readonly deps: PushDependencies) {
    this.value = initial(deps.permission?.());
    if (deps.remembered?.()) this.value.phase = "revalidation_pending";
  }
  get snapshot() { return this.value; }
  get sessionKey() { return this.context?.sessionKey ?? null; }
  subscribe = (callback: () => void) => { this.listeners.add(callback); return () => { this.listeners.delete(callback); }; };
  private emit(value: PushState) { this.value = value; for (const callback of this.listeners) callback(); }
  private check(epoch: number) { if (epoch !== this.epoch) throw new Error("push_cancelled"); }
  private permission(): PushPermission {
    return this.deps.permission?.() ?? (this.sdk?.Notifications.permission ? "granted" : "default");
  }
  refreshPermission = () => {
    const permission = this.permission();
    if (permission === this.value.permission) return;
    this.emit({ ...this.value, permission, identityConfirmed: false,
      phase: this.value.failureCode ? "unavailable" : this.context ? "revalidation_pending" : this.value.phase });
    if (this.sdk) this.observe();
  };
  markPending = () => { this.emit({ ...this.value, permission: this.permission(), phase: this.value.failureCode ? "unavailable" : "revalidation_pending", identityConfirmed: false }); };
  private busy(operation: () => Promise<void>) {
    if (this.pending) return this.pending;
    const pending = this.deps.exclusive ? this.deps.exclusive(operation) : operation();
    this.pending = pending;
    void pending.finally(() => {
      if (this.pending !== pending) return;
      this.pending = null;
      if (this.recheckRequested && !this.revoking && !this.needsReload && this.context && this.sdk) {
        this.recheckRequested = false;
        queueMicrotask(() => { void this.confirm().catch(() => {}); });
      }
    }).catch(() => {});
    return pending;
  }
  quarantine = () => {
    if (this.sdk) this.listen(this.sdk, false);
    ++this.epoch;
    this.needsReload = true;
    this.context = null;
    this.markPending();
  };
  /** Authenticated identity replacement closes only the captured old backend
   * binding. A passive probe must never opt out/logout/unsubscribe the browser. */
  invalidateContext = async (expectedKey?: string) => {
    if (expectedKey && this.context && this.context.sessionKey !== expectedKey) return;
    const context = this.context;
    this.quarantine();
    const invalidate = () => this.deps.invalidateBinding?.(context, expectedKey) ?? Promise.resolve();
    if (this.deps.exclusive) await this.deps.exclusive(invalidate); else await invalidate();
  };
  private track(operation: () => Promise<unknown>) {
    const pending = operation();
    return this.deps.track ? this.deps.track(pending) : pending;
  }
  private async sdkStep(operation: () => Promise<unknown>) {
    try { await bounded(() => this.track(operation), 12000); }
    catch (error) {
      if (error instanceof Error && error.message === "push_cleanup_timeout") {
        this.needsReload = true;
        throw Error("push_sdk_timeout");
      }
      throw error;
    }
  }
  /** The SDK can expose permission before registering a usable push subscription.
   * PixWiki / DesafIA both wait for the actual subscription ID. Keep bounded.
   * This helper never registers, logs in or prompts on its own. */
  private async waitForSubscription(sdk: OneSignalV16, epoch: number) {
    for (let attempt = 0; attempt < 32; attempt++) {
      this.check(epoch);
      if (this.permission() !== "granted") return;
      if (sdk.Notifications.permission && sdk.User.PushSubscription.optedIn && sdk.User.PushSubscription.id && sdk.User.PushSubscription.token) return;
      await new Promise<void>(resolve => setTimeout(resolve, 250));
    }
  }
  private observe = () => {
    if (!this.sdk || this.value.failureCode) return;
    this.markPending();
    this.recheckRequested = true;
    if (this.pending) return;
    this.recheckRequested = false;
    // SDK events never prompt, opt in, login or grant consent.
    queueMicrotask(() => { void this.confirm().catch(() => {}); });
  };
  private listen(sdk: OneSignalV16, add: boolean) {
    sdk.User.removeEventListener("change", this.observe);
    sdk.User.PushSubscription.removeEventListener("change", this.observe);
    sdk.Notifications.removeEventListener("permissionChange", this.observe);
    if (add) {
      sdk.User.addEventListener("change", this.observe);
      sdk.User.PushSubscription.addEventListener("change", this.observe);
      sdk.Notifications.addEventListener("permissionChange", this.observe);
    }
  }
  private valid(context: PushContext) {
    const app = pushAppForOrigin(this.deps.origin);
    return Boolean(app && context.registrationEnabled && context.externalId && context.sessionKey &&
      context.appId === app.appId && context.origin === app.origin);
  }
  private async failed(error: unknown, epoch: number) {
    if (epoch !== this.epoch) return;
    if (definitivePushFailure(error)) {
      // 401/403 from background session refresh is not a withdrawal of consent.
      // Actual identity replacement invalidates the old backend lease only.
      if (error instanceof Error && error.message === "push_identity_changed") {
        const context = this.context;
        this.quarantine();
        await this.deps.invalidateBinding?.(context, context?.sessionKey).catch(() => {});
      } else this.markPending();
    } else if (error instanceof Error && /^(push_native_service_unavailable|push_native_permission_blocked|push_native_configuration_invalid|push_native_registration_unavailable|push_worker_not_ready)$/.test(error.message)) {
      this.recheckRequested = false;
      this.emit({ ...this.value, phase: "unavailable", identityConfirmed: false, failureCode: error.message });
    } else this.markPending(); // Offline/timeout/provider delay cannot destroy a healthy subscription.
  }
  prepare(consent: boolean) {
    if (this.needsReload) return Promise.reject(Error("push_reload_required"));
    if (this.revoking || !consent || !pushAppForOrigin(this.deps.origin)) return Promise.reject(new Error("push_consent_or_origin_required"));
    return this.busy(async () => {
      const epoch = this.epoch;
      this.emit({ ...initial(this.permission()), phase: "preparing" });
      try {
        const context = await this.deps.context(); this.check(epoch);
        this.deps.trace?.("prepare_ok", {});
        if (!this.valid(context)) throw new Error("push_configuration_pending");
        if (this.context && this.sdk && this.context.externalId !== context.externalId) {
          this.quarantine(); throw Error("push_context_replaced");
        }
        this.context = context;
        const sdk = this.sdk ?? await this.deps.load(); this.sdk = sdk; this.check(epoch);
        // Official v16/DesafIA sequence: required -> init (loader), then given.
        await this.sdkStep(async () => { await sdk.setConsentGiven(true); }); this.check(epoch);
        if (sdk.User.externalId !== context.externalId) {
          // Do NOT optOut on a fresh anonymous SDK instance: it can create
          // a disabled subscription in OneSignal before the user opts in.
          // A different logged-in owner is never changed by this workflow.
          if (sdk.User.externalId) {
            this.quarantine(); throw Error("push_context_replaced");
          }
          await this.sdkStep(() => sdk.login(context.externalId!)); this.check(epoch);
        }
        this.listen(sdk, true);
        await this.confirmCurrent(epoch);
      } catch (error) { await this.failed(error, epoch); throw error; }
    });
  }
  /** Restore only after authenticated GET proves remembered actor/app AND existing device cookie.
   * No login, optIn or permission prompt is allowed on this path. */
  restore(fresh: PushContext, signal?: AbortSignal) {
    if (signal?.aborted) return Promise.reject(Error("push_cancelled"));
    if (this.needsReload) return Promise.reject(Error("push_reload_required"));
    if (this.revoking) return Promise.reject(Error("push_cancelled"));
    // The session guard still validates ownership first, but passive focus/timer
    // checks cannot hide a proven native failure or retry the Push service.
    if (this.value.failureCode) { this.markPending(); return Promise.resolve(); }
    return this.busy(async () => {
      const epoch = this.epoch;
      let consentStarted = false;
      const cancel = () => {
        if (epoch !== this.epoch) return;
        ++this.epoch;
        if (consentStarted) this.needsReload = true;
        this.markPending();
      };
      signal?.addEventListener("abort", cancel, { once: true });
      this.markPending();
      try {
        if (signal?.aborted) { cancel(); this.check(epoch); }
        if (!this.deps.remembered?.()) return;
        // Re-read inside the cross-tab lock; cached UI/guard GET is not authority.
        const current = await (this.deps.readContext ?? this.deps.context)(); this.check(epoch);
        if (!this.valid(current) || this.deps.rememberedContext?.(current) === false ||
          current.externalId !== fresh.externalId || current.sessionKey !== fresh.sessionKey) {
          this.quarantine(); throw Error("push_context_replaced");
        }
        if (this.context && this.context.externalId !== current.externalId) {
          this.quarantine(); throw Error("push_context_replaced");
        }
        this.context = current;
        const sdk = this.sdk ?? await this.deps.load(); this.sdk = sdk; this.check(epoch);
        consentStarted = true;
        await this.sdkStep(async () => { await sdk.setConsentGiven(true); }); this.check(epoch);
        if (!sdk.User.externalId) {
          // Passive reload cannot silently login/optIn. Leave recovery to the
          // customer's explicit click instead of permanently quarantining it.
          this.markPending(); return;
        }
        if (sdk.User.externalId !== current.externalId) {
          this.quarantine(); throw Error("push_context_replaced");
        }
        this.listen(sdk, true);
        await this.confirmCurrent(epoch);
      } catch (error) { await this.failed(error, epoch); throw error; }
      finally { signal?.removeEventListener("abort", cancel); }
    });
  }
  /** Explicit permission button only: request starts in the user gesture. */
  requestPermission() {
    if (this.revoking || this.pending || !this.sdk || !this.context) return Promise.reject(new Error("push_not_prepared"));
    const sdk = this.sdk, context = this.context, epoch = this.epoch;
    // Browser permission is requested synchronously in the click, before waiting
    // for the cross-tab lock. The native API alone does not enroll with OneSignal.
    let permissionRequest: Promise<unknown>;
    try {
      permissionRequest = this.permission() === "default"
        ? (this.deps.requestNativePermission?.() ?? sdk.Notifications.requestPermission())
        : Promise.resolve();
    } catch (error) { return Promise.reject(error); }
    // Avoid an unhandled rejection while the operation is waiting for its lock.
    void permissionRequest.catch(() => {});
    return this.busy(async () => {
      try {
        if (this.permission() === "denied" || this.permission() === "unsupported") { await this.confirmCurrent(epoch); return; }
        await permissionRequest; this.check(epoch);
        if (this.permission() !== "granted") { await this.confirmCurrent(epoch); return; }
        const fresh = await (this.deps.readContext ?? this.deps.context)(); this.check(epoch);
        if (!this.valid(fresh) || fresh.externalId !== context.externalId || fresh.sessionKey !== context.sessionKey) throw new Error("push_identity_changed");
        // OneSignal v16 Notifications.requestPermission() calls registerForPush(),
        // which creates the actual PushManager subscription. Native
        // Notification.requestPermission() + optIn() only changes permissions and
        // local opted-out state, leaving no Web Push token (field QA).
        await this.sdkStep(() => sdk.Notifications.requestPermission()); this.check(epoch);
        await this.sdkStep(() => sdk.User.PushSubscription.optIn()); this.check(epoch);
        await this.waitForSubscription(sdk, epoch);
        await this.confirmCurrent(epoch);
      } catch (error) { await this.failed(error, epoch); throw error; }
    });
  }
  /** Explicit customer recovery after native permission was already granted.
   * Unlike passive restore(), this click may login and optIn the device.
   * An existing consent marker AND a fresh matching server lease are mandatory.
   * Never attach or opt-out another account's existing SDK identity. */
  completeActivation() {
    if (this.needsReload) return Promise.reject(Error("push_reload_required"));
    if (this.revoking) return Promise.reject(Error("push_cancelled"));
    return this.busy(async () => {
      const epoch = this.epoch;
      try {
        if (!this.deps.remembered?.()) throw Error("push_consent_missing");
        const fresh = await (this.deps.readContext ?? this.deps.context)(); this.check(epoch);
        if (!this.valid(fresh) || this.deps.rememberedContext?.(fresh) === false ||
            this.context && (this.context.externalId !== fresh.externalId || this.context.sessionKey !== fresh.sessionKey)) {
          this.quarantine(); throw Error("push_context_replaced");
        }
        this.context = fresh;
        const sdk = this.sdk ?? await this.deps.load(); this.sdk = sdk; this.check(epoch);
        await this.sdkStep(async () => { await sdk.setConsentGiven(true); }); this.check(epoch);
        if (sdk.User.externalId && sdk.User.externalId !== fresh.externalId) {
          this.quarantine(); throw Error("push_context_replaced");
        }
        if (!sdk.User.externalId) {
          // There is no foreign owner: the authenticated, remembered actor may
          // rebuild its missing SDK identity. Never log in during passive restore.
          await this.sdkStep(() => sdk.login(fresh.externalId!)); this.check(epoch);
        }
        if (sdk.User.externalId !== fresh.externalId) throw Error("push_identity_changed");
        this.listen(sdk, true);
        if (this.permission() !== "granted") {
          await this.confirmCurrent(epoch);
          return; // native permission requires its separate user-gesture button
        }
        // This is a direct user click, not passive restore. Browser permission
        // and an SDK subscription id alone do not mean that OneSignal has
        // enabled the subscription (field QA: REST returned enabled=false).
        // Register the native PushManager subscription through OneSignal's
        // supported API, even if Chrome already granted permission.
        await this.sdkStep(() => sdk.Notifications.requestPermission()); this.check(epoch);
        // Explicitly opt in even if the SDK's local optedIn flag is stale.
        await this.sdkStep(() => sdk.User.PushSubscription.optIn()); this.check(epoch);
        await this.waitForSubscription(sdk, epoch);
        // SDK registerForPush catches native subscribe errors internally. A
        // token-less optedIn record is not fixed by repeated login/optIn calls.
        // Recover the missing native subscription once, with this app's public
        // VAPID key, then let the official SDK register that existing subscription.
        let repairedNative = false;
        const repairNative = async () => {
          if (!this.deps.recoverNative || repairedNative) throw Error("push_subscription_pending");
          repairedNative = true;
          await this.sdkStep(this.deps.recoverNative); this.check(epoch);
          await this.sdkStep(() => sdk.Notifications.requestPermission()); this.check(epoch);
          await this.waitForSubscription(sdk, epoch);
        };
        if (!sdk.User.PushSubscription.token && this.deps.recoverNative) await repairNative();
        try { await this.confirmCurrent(epoch); }
        catch (error) {
          if (!(error instanceof PushClientError && error.code === "push_native_subscription_pending") || repairedNative || !this.deps.recoverNative) throw error;
          await repairNative();
          await this.confirmCurrent(epoch);
        }
        if (this.value.phase !== "verified") throw Error("push_subscription_pending");
      } catch (error) { await this.failed(error, epoch); throw error; }
    });
  }
  confirm() {
    if (this.revoking) return Promise.reject(new Error("push_cancelled"));
    if (this.pending) return this.pending;
    const epoch = this.epoch;
    return this.busy(async () => {
      try { await this.confirmCurrent(epoch); }
      catch (error) { await this.failed(error, epoch); throw error; }
    });
  }
  private async confirmCurrent(epoch: number, renewed = false): Promise<void> {
    const sdk = this.sdk, context = this.context;
    this.check(epoch);
    const permission = this.permission();
    if (!sdk || !context) { this.markPending(); return; }
    if (sdk.User.externalId !== context.externalId) throw Error("push_identity_changed");
    const optedIn = sdk.User.PushSubscription.optedIn, id = sdk.User.PushSubscription.id;
    this.deps.trace?.("permission", { permission });
    this.deps.trace?.("subscription", { subscriptionPresent: Boolean(id && sdk.User.PushSubscription.token && optedIn) });
    if (permission !== "granted" || !sdk.Notifications.permission || !optedIn || !id || !sdk.User.PushSubscription.token) {
      this.emit({ phase: permission === "granted" ? "confirmation_required" : "permission_required",
        permission, optedIn, subscriptionId: id, identityConfirmed: false }); return;
    }
    const fresh = await (this.deps.readContext ?? this.deps.context)(); this.check(epoch);
    if (!this.valid(fresh) || fresh.externalId !== context.externalId || fresh.sessionKey !== context.sessionKey) throw Error("push_identity_changed");
    let confirmed: boolean;
    try {
      if (fresh.generation !== context.generation) throw new PushClientError(409, "device_context_changed");
      confirmed = await this.deps.confirm(id, context); this.check(epoch);
    } catch (error) {
      const code = error instanceof PushClientError ? error.code : "push_confirmation_unavailable";
      this.deps.trace?.("confirm_error", { code });
      if (!renewed && this.deps.remembered?.() && error instanceof PushClientError &&
          ["device_context_changed", "push_context_changed"].includes(code) && fresh.generation && fresh.generation === context.generation) {
        // Only renew the same authenticated actor/app/cookie context once.
        // A missing cookie, another alias/account or another session never retries.
        const next = await this.deps.context(); this.check(epoch);
        if (!this.valid(next) || next.externalId !== context.externalId || next.sessionKey !== context.sessionKey || next.generation !== context.generation)
          throw Error("push_identity_changed");
        this.context = next;
        return this.confirmCurrent(epoch, true);
      }
      throw error;
    }
    if (!confirmed || sdk.User.PushSubscription.id !== id || !sdk.User.PushSubscription.optedIn || !sdk.User.PushSubscription.token ||
      this.permission() !== "granted" || !sdk.Notifications.permission || sdk.User.externalId !== context.externalId) throw new Error("push_not_confirmed");
    this.emit({ phase: "verified", permission: "granted", optedIn: true, subscriptionId: id, identityConfirmed: true });
    this.deps.trace?.("confirm_ok", {});
  }
  private async cleanup(reason: "manual" | "logout" = "manual") {
    const context = this.context;
    if (!this.sdk && !context && !this.deps.remembered?.()) return;
    if (this.deps.canCleanup && !await this.deps.canCleanup(context).catch(() => false)) {
      this.deps.forgetConsent?.(context);
      this.quarantine();
      throw Error("push_context_replaced");
    }
    let failure = false;
    if (this.sdk) {
      this.listen(this.sdk, false);
      // logout is a no-op after consent withdrawal; attempt all steps even when offline.
      try { await bounded(() => this.track(() => this.sdk!.User.PushSubscription.optOut())); } catch { failure = true; }
      try { await bounded(() => this.track(() => this.sdk!.logout())); } catch { failure = true; }
      try { await bounded(() => this.track(async () => { await this.sdk!.setConsentGiven(false); })); } catch { failure = true; }
    }
    try { await bounded(() => this.track(this.deps.unsubscribeNative)); } catch { failure = true; }
    try { await bounded(() => this.track(() => this.deps.clearBinding(context, reason))); } catch { failure = true; }
    this.context = null;
    if (failure) { this.needsReload = true; throw new Error("push_revocation_incomplete"); }
  }
  /** Local cleanup is not a durable provider/backend revocation receipt. */
  revoke(reason: "manual" | "logout" = "manual") {
    if (this.revoking) return this.revoking;
    ++this.epoch;
    this.deps.trace?.("revoke", { reason });
    const pending = this.pending;
    this.emit({ ...initial(this.permission()), phase: "revoked" });
    this.revoking = (async () => {
      if (pending) { try { await bounded(() => pending); } catch (error) { if (error instanceof Error && error.message === "push_cleanup_timeout") this.needsReload = true; } }
      try { if (this.deps.exclusive) await this.deps.exclusive(() => this.cleanup(reason)); else await this.cleanup(reason); }
      catch (error) { this.emit({ ...initial(this.permission()), phase: "unavailable" }); throw error; }
    })();
    const current = this.revoking;
    void current.finally(() => { if (this.revoking === current) this.revoking = null; }).catch(() => {});
    return current;
  }
}

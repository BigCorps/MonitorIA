import { pushAppForOrigin } from "./push-config";
import type { OneSignalV16, PushContext, PushState } from "./push-types";

export type PushDependencies = {
  origin: string;
  load: () => Promise<OneSignalV16>;
  context: () => Promise<PushContext>;
  confirm: (subscriptionId: string) => Promise<boolean>;
  unsubscribeNative: () => Promise<void>;
  clearBinding: () => Promise<void>;
};
const initial = (): PushState => ({ phase: "idle", permission: false, optedIn: false, subscriptionId: null, identityConfirmed: false });
export class PushController {
  private sdk: OneSignalV16 | null = null;
  private context: PushContext | null = null;
  private epoch = 0;
  private pending: Promise<void> | null = null;
  private revoking: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  private value = initial();
  constructor(private readonly deps: PushDependencies) {}
  get snapshot() { return this.value; }
  get sessionKey() { return this.context?.sessionKey ?? null; }
  subscribe = (callback: () => void) => { this.listeners.add(callback); return () => { this.listeners.delete(callback); }; };
  private emit(value: PushState) { this.value = value; for (const callback of this.listeners) callback(); }
  private check(epoch: number) { if (epoch !== this.epoch) throw new Error("push_cancelled"); }
  private busy(operation: () => Promise<void>) {
    if (this.pending) return this.pending;
    const pending = operation();
    this.pending = pending;
    void pending.finally(() => { if (this.pending === pending) this.pending = null; }).catch(() => {});
    return pending;
  }
  private observe = () => {
    if (!this.sdk) return;
    const sameIdentity = this.sdk.User.externalId === this.context?.externalId;
    const sameSubscription = this.value.subscriptionId === this.sdk.User.PushSubscription.id;
    this.emit({ phase: this.sdk.Notifications.permission && this.sdk.User.PushSubscription.optedIn ? "confirmation_required" : "permission_required", permission: this.sdk.Notifications.permission,
      optedIn: this.sdk.User.PushSubscription.optedIn, subscriptionId: this.sdk.User.PushSubscription.id,
      identityConfirmed: false,
      ...(sameIdentity && sameSubscription && this.value.identityConfirmed && this.sdk.Notifications.permission && this.sdk.User.PushSubscription.optedIn ? { phase: "verified", identityConfirmed: true } : {}),
    });
  };
  prepare(consent: boolean) {
    if (this.revoking || !consent || !pushAppForOrigin(this.deps.origin)) return Promise.reject(new Error("push_consent_or_origin_required"));
    return this.busy(async () => {
      const epoch = this.epoch;
      this.emit({ ...initial(), phase: "preparing" });
      try {
        const context = await this.deps.context(); this.check(epoch);
        const app = pushAppForOrigin(this.deps.origin)!;
        if (!context.registrationEnabled || !context.externalId || context.appId !== app.appId || context.origin !== app.origin) throw new Error("push_configuration_pending");
        this.context = context;
        const sdk = await this.deps.load(); this.sdk = sdk; this.check(epoch);
        await sdk.setConsentGiven(true); this.check(epoch);
        // Do not keep another account's subscription opted in while changing identity.
        await sdk.User.PushSubscription.optOut(); this.check(epoch);
        await sdk.login(context.externalId); this.check(epoch);
        sdk.User.removeEventListener("change", this.observe);
        sdk.User.PushSubscription.removeEventListener("change", this.observe);
        sdk.User.addEventListener("change", this.observe);
        sdk.User.PushSubscription.addEventListener("change", this.observe);
        this.emit({ ...initial(), phase: "permission_required", permission: sdk.Notifications.permission });
      } catch (error) {
        if (epoch === this.epoch) this.emit({ ...initial(), phase: "unavailable" });
        throw error;
      }
    });
  }
  /** Called only by the explicit permission button, with SDK already prepared. */
  requestPermission() {
    if (this.revoking || this.pending || !this.sdk || !this.context) return Promise.reject(new Error("push_not_prepared"));
    const sdk = this.sdk, context = this.context, epoch = this.epoch;
    return this.busy(async () => {
      try {
        // First operation stays in the user gesture; no network before the native permission request.
        await sdk.Notifications.requestPermission(); this.check(epoch);
        if (!sdk.Notifications.permission) { this.observe(); return; }
        const fresh = await this.deps.context(); this.check(epoch);
        if (!fresh.registrationEnabled || fresh.externalId !== context.externalId || fresh.appId !== context.appId || fresh.origin !== context.origin) throw new Error("push_identity_changed");
        await sdk.User.PushSubscription.optIn(); this.check(epoch);
        await this.confirmCurrent(epoch);
      } catch (error) {
        if (epoch === this.epoch) {
          await this.cleanup();
          this.emit({ ...initial(), phase: "unavailable" });
        }
        throw error;
      }
    });
  }
  confirm() {
    if (this.revoking) return Promise.reject(new Error("push_cancelled"));
    if (this.pending) return this.pending;
    const epoch = this.epoch;
    return this.busy(async () => {
      try { await this.confirmCurrent(epoch); }
      catch (error) {
        if (epoch === this.epoch) {
          try { await this.cleanup(); } finally { this.emit({ ...initial(), phase: "unavailable" }); }
        }
        throw error;
      }
    });
  }
  private async confirmCurrent(epoch: number) {
    const sdk = this.sdk, context = this.context;
    this.check(epoch);
    if (!sdk || !context || !sdk.Notifications.permission || !sdk.User.PushSubscription.optedIn ||
      !sdk.User.PushSubscription.id || sdk.User.externalId !== context.externalId) { this.observe(); return; }
    const id = sdk.User.PushSubscription.id;
    const confirmed = await this.deps.confirm(id); this.check(epoch);
    // Re-check after the request: SDK events may have changed identity or subscription meanwhile.
    if (!confirmed || sdk.User.PushSubscription.id !== id || !sdk.User.PushSubscription.optedIn ||
      !sdk.Notifications.permission || sdk.User.externalId !== context.externalId) throw new Error("push_not_confirmed");
    this.emit({ phase: "verified", permission: true, optedIn: true, subscriptionId: id, identityConfirmed: true });
  }
  private async cleanup() {
    let failure = false;
    if (this.sdk) {
      this.sdk.User.removeEventListener("change", this.observe);
      this.sdk.User.PushSubscription.removeEventListener("change", this.observe);
      // logout is a no-op after consent has been withdrawn in the official SDK.
      try { await this.sdk.User.PushSubscription.optOut(); } catch { failure = true; }
      try { await this.sdk.logout(); } catch { failure = true; }
      try { await this.sdk.setConsentGiven(false); } catch { failure = true; }
    }
    try { await this.deps.unsubscribeNative(); } catch { failure = true; }
    try { await this.deps.clearBinding(); } catch { failure = true; }
    this.context = null;
    if (failure) throw new Error("push_revocation_incomplete");
  }
  /** Cancels pending login/permission BEFORE waiting for it, then performs cleanup in order. */
  revoke() {
    if (this.revoking) return this.revoking;
    ++this.epoch;
    const pending = this.pending;
    this.emit({ ...initial(), phase: "revoked" });
    this.revoking = (async () => {
      // Stop the existing browser endpoint immediately, even if an SDK login is still pending.
      try { await this.deps.unsubscribeNative(); } catch {}
      if (pending) { try { await pending; } catch {} }
      try { await this.cleanup(); }
      catch (error) { this.emit({ ...initial(), phase: "unavailable" }); throw error; }
    })();
    const current = this.revoking;
    void current.finally(() => { if (this.revoking === current) this.revoking = null; }).catch(() => {});
    return current;
  }
}

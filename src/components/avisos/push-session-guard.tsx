"use client";

import { useEffect } from "react";
import { AUTH_CANONICAL_ORIGIN } from "@/src/lib/auth-origin";
import { finishPushSignout } from "@/src/avisos/push-signout";
import { PushContextGuard } from "@/src/avisos/push-context-guard";
import { createClient } from "@/src/lib/supabase/client";
import { browserPushController, readPushContext, savedPushSessionKey, PUSH_CONTEXT_STORAGE_KEY, PUSH_CONTEXT_EVENT } from "@/src/avisos/push-browser";

/** Restore only remembered, server-validated consent; never request permission or opt in. */
export function PushSessionGuard() {
  useEffect(() => {
    const controller = browserPushController();
    let subscription: { unsubscribe(): void } | null = null;
    const guard = new PushContextGuard({
      expected: () => controller.sessionKey ?? savedPushSessionKey(),
      read: async signal => {
        if (!subscription) {
          const { data } = createClient().auth.onAuthStateChange(event => {
            if (event === "SIGNED_OUT") {
              controller.markPending();
              queueMicrotask(() => { void guard?.verify(); });
            } else if (event === "USER_UPDATED" || event === "SIGNED_IN") {
              queueMicrotask(() => { void guard.verify(); });
            }
          });
          subscription = data.subscription;
        }
        return readPushContext(signal);
      },
      invalidate: expectedKey => controller.invalidateContext(expectedKey),
      pending: controller.markPending,
      valid: (fresh, signal) => controller.restore(fresh, signal),
    });
    const storage = (event: StorageEvent) => {
      if (event.key !== PUSH_CONTEXT_STORAGE_KEY) return;
      if (event.newValue === null) controller.markPending();
      void guard.verify();
    };
    const visible = () => { if (document.visibilityState === "visible") { controller.refreshPermission(); void guard.verify(); } };
    window.addEventListener("focus", visible);
    window.addEventListener("online", visible);
    window.addEventListener("storage", storage);
    window.addEventListener(PUSH_CONTEXT_EVENT, visible);
    window.addEventListener("pageshow", visible);
    document.addEventListener("visibilitychange", visible);
    const leaving = new WeakSet<HTMLFormElement>();
    const signout = (event: Event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== "post") return;
      const action = new URL(form.action, window.location.origin);
      if (action.pathname !== "/auth/signout" ||
        ![window.location.origin, AUTH_CANONICAL_ORIGIN].includes(action.origin)) return;
      event.preventDefault();
      if (leaving.has(form)) return;
      leaving.add(form);
      void finishPushSignout(() => controller.revoke("logout"), () => HTMLFormElement.prototype.submit.call(form));
    };
    document.addEventListener("submit", signout, true);
    const interval = window.setInterval(visible, 60000);
    void guard.verify();
    return () => {
      document.removeEventListener("submit", signout, true);
      guard.dispose();
      subscription?.unsubscribe();
      window.clearInterval(interval);
      window.removeEventListener("focus", visible);
      window.removeEventListener("online", visible);
      window.removeEventListener("storage", storage);
      window.removeEventListener(PUSH_CONTEXT_EVENT, visible);
      window.removeEventListener("pageshow", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  return null;
}

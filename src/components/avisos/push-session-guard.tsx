"use client";

import { useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { createClient } from "@/src/lib/supabase/client";
import { browserPushController, readPushContext, revokeBrowserPush, savedPushSessionKey, PUSH_CONTEXT_STORAGE_KEY, PUSH_CONTEXT_EVENT } from "@/src/avisos/push-browser";

/** No SDK load/consent/prompt here. Only revoke an existing local session on auth changes. */
export function PushSessionGuard() {
  useEffect(() => {
    const controller = browserPushController();
    let checking = false;
    let subscription: { unsubscribe(): void } | null = null;
    const verify = async () => {
      const expected = controller.sessionKey ?? savedPushSessionKey();
      if (!expected || checking) return;
      checking = true;
      try {
        if (!subscription) {
          const { data } = createClient().auth.onAuthStateChange(event => {
            if (event === "SIGNED_OUT" || event === "USER_UPDATED" || event === "SIGNED_IN") {
              queueMicrotask(() => { void verify(); });
            }
          });
          subscription = data.subscription;
        }
        const fresh = await readPushContext();
        if (!fresh.registrationEnabled || fresh.sessionKey !== expected) await controller.revoke();
      } catch { await controller.revoke().catch(() => {}); }
      finally { checking = false; }
    };
    const storage = (event: StorageEvent) => {
      if (event.key !== PUSH_CONTEXT_STORAGE_KEY) return;
      if (event.newValue === null) void controller.revoke().catch(() => {});
      else void verify();
    };
    const visible = () => { if (document.visibilityState === "visible") void verify(); };
    window.addEventListener("focus", visible);
    window.addEventListener("storage", storage);
    window.addEventListener(PUSH_CONTEXT_EVENT, visible);
    window.addEventListener("pageshow", visible);
    document.addEventListener("visibilitychange", visible);
    const interval = window.setInterval(visible, 60000);
    void verify();
    return () => {
      subscription?.unsubscribe();
      window.clearInterval(interval);
      window.removeEventListener("focus", visible);
      window.removeEventListener("storage", storage);
      window.removeEventListener(PUSH_CONTEXT_EVENT, visible);
      window.removeEventListener("pageshow", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  return null;
}
export function PushSignoutForm({ children }: { children: ReactNode }) {
  const leaving = useRef(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (leaving.current) return;
    leaving.current = true;
    const form = event.currentTarget;
    // Never prevent account logout if provider cleanup is unavailable.
    void Promise.race([
      revokeBrowserPush(),
      new Promise<void>(resolve => window.setTimeout(resolve, 3000)),
    ]).catch(() => {}).finally(() => form.submit());
  };
  return <form action="/auth/signout" method="post" onSubmit={submit}>{children}</form>;
}

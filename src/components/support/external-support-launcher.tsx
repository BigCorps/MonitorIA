"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { createSupportSession, supportOptions, type SupportOptions } from "./support-embed";
import styles from "./external-support-launcher.module.css";

/** Preserve the mounted support conversation across internal onboarding steps. */
export function ExternalSupportLauncher() {
  const pathname = usePathname();
  const optionsRef = useRef<SupportOptions | null>(null);
  const sessionRef = useRef<ReturnType<typeof createSupportSession> | null>(null);
  const [state, setState] = useState<{ options: SupportOptions | null; loading: boolean; mounted: boolean; error: boolean }>({
    options: null, loading: false, mounted: false, error: false,
  });
  if (!sessionRef.current) sessionRef.current = createSupportSession();

  useEffect(() => {
    const next = supportOptions(pathname, window.location.hostname, window.location.search);
    optionsRef.current = next;
    setState(current => ({ ...current, options: next, error: false }));
  }, [pathname]);

  useEffect(() => {
    let active = true;
    function open() {
      const options = optionsRef.current;
      if (!options) return;
      setState(current => ({ ...current, loading: true, error: false }));
      void sessionRef.current?.open(options).then(() => {
        if (active) setState(current => ({ ...current, mounted: true, loading: false }));
      }).catch(() => {
        if (active) setState(current => ({ ...current, loading: false, error: true }));
      });
    }
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element
        ? event.target.closest('[data-monitoria-support-open="monitoria"]') : null;
      if (!target || !optionsRef.current) return;
      event.preventDefault();
      open();
    };
    document.addEventListener("click", onClick);
    return () => {
      active = false;
      document.removeEventListener("click", onClick);
      sessionRef.current?.dispose();
      sessionRef.current = null;
    };
  }, []);

  if (!state.options) return null;
  const floating = state.options.mode === "floating";
  return (
    <>
      {floating && !state.mounted && (
        <button type="button"
          className={`${styles.link} ${state.options.variant === "vip" ? styles.vip : styles.standard}`}
          aria-label="Abrir suporte da MonitorIA" aria-busy={state.loading} disabled={state.loading}
          data-monitoria-support-open="monitoria">
          {/* Keep the first-paint icon identical to minhAi's published floating trigger.
              The embed still loads only after an explicit user click. */}
          <svg aria-hidden="true" viewBox="0 0 24 24" width="25" height="25"
            fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
          </svg>
        </button>
      )}
      {state.error && <p role="status" className={`${styles.error} ${floating ? styles.floatingError : styles.manualError}`}>
        Não foi possível abrir o suporte agora. Tente novamente.
      </p>}
    </>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { createSupportSession, supportOptions, type SupportOptions } from "./support-embed";
import styles from "./external-support-launcher.module.css";

/** Explicit click only; no camera, account, organization or session data supplied. */
export function ExternalSupportLauncher() {
  const pathname = usePathname();
  const [state, setState] = useState<{ options: SupportOptions | null; loading: boolean; mounted: boolean; error: boolean }>({ options: null, loading: false, mounted: false, error: false });
  const open = useRef<(() => void) | null>(null);

  useEffect(() => {
    const options = supportOptions(pathname, window.location.hostname);
    const session = createSupportSession();
    let active = true;
    setState({ options, loading: false, mounted: false, error: false });
    const show = () => {
      if (!options || !active) return;
      setState(s => ({ ...s, loading: true, error: false }));
      session.open(options).then(() => {
        if (active) setState(s => ({ ...s, mounted: true, loading: false }));
      }).catch(() => {
        if (active) setState(s => ({ ...s, loading: false, error: true }));
      });
    };
    open.current = show;
    const onClick = (event: MouseEvent) => {
      const button = event.target instanceof Element ? event.target.closest('[data-monitoria-support-open="monitoria"]') : null;
      if (!button || options?.mode !== "manual") return;
      event.preventDefault();
      show();
    };
    document.addEventListener("click", onClick);
    return () => {
      active = false;
      open.current = null;
      document.removeEventListener("click", onClick);
      session.dispose();
    };
  }, [pathname]);

  if (!state.options) return null;
  const floating = state.options.mode === "floating";
  return (
    <>
      {floating && !state.mounted && (
        <button
          type="button"
          className={`${styles.link} ${state.options.variant === "vip" ? styles.vip : styles.standard}`}
          aria-label="Abrir suporte do MonitorIA"
          aria-busy={state.loading}
          disabled={state.loading}
          onClick={() => open.current?.()}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
          </svg>
        </button>
      )}
      {state.error && <p role="status" className={`${styles.error} ${floating ? styles.floatingError : styles.manualError}`}>Não foi possível abrir o suporte agora. Tente novamente.</p>}
    </>
  );
}

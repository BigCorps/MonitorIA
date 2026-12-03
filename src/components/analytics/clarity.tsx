"use client";

import { useEffect, useLayoutEffect } from "react";
import { ANALYTICS_CONSENT_STORAGE_KEY } from "@/src/lib/analytics";
import { clarityLandingAllowed } from "@/src/lib/clarity-policy";

const SCRIPT_ID = "ms-clarity";
type ClarityQueue = ((...args: unknown[]) => void) & { q?: unknown[][] };

/**
 * NUNCA montar no layout global, dashboard ou onboarding privado.
 * Somente landings públicas; não há coleta sem aceite explícito.
 */
export function ClarityScript() {
  const projectId = process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID?.trim();

  useLayoutEffect(() => {
    const initialPath = window.location.pathname;
    const loaded = () => !!document.getElementById(SCRIPT_ID);
    const stop = () => window.clarity?.("stop");
    // Next Link otherwise preserves a document containing an active recorder.
    // Force a document boundary before leaving a public marketing page.
    const onClick = (event: MouseEvent) => {
      if (!loaded() || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      const next = new URL(link.href, window.location.href);
      if (next.origin !== window.location.origin || next.pathname === window.location.pathname) return;
      event.preventDefault();
      event.stopPropagation();
      stop();
      window.location.assign(next.href);
    };
    const onPopState = () => {
      if (loaded() && window.location.pathname !== initialPath) {
        stop();
        window.location.reload();
      }
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState, true);
      if (!loaded()) return;
      // A programmatic transition must also end the recorder. A fresh
      // document prevents Clarity's own SPA history restart from surviving.
      if (window.location.pathname !== initialPath) {
        stop();
        if (!clarityLandingAllowed(window.location.hostname, window.location.pathname)) window.location.reload();
      } else {
        queueMicrotask(() => {
          if (window.location.pathname !== initialPath) {
            stop();
            if (!clarityLandingAllowed(window.location.hostname, window.location.pathname)) window.location.reload();
          }
        });
      }
    };
  }, []);

  useEffect(() => {
    if (!projectId || !/^[a-zA-Z0-9]+$/.test(projectId)) return;
    const sync = () => {
      let granted = false;
      try { granted = localStorage.getItem(ANALYTICS_CONSENT_STORAGE_KEY) === "granted"; } catch { /* Fail closed. */ }
      if (!clarityLandingAllowed(window.location.hostname, window.location.pathname)) return;
      const existing = document.getElementById(SCRIPT_ID);
      if (!granted) {
        if (existing) {
          window.clarity?.("consentv2", { ad_Storage: "denied", analytics_Storage: "denied" });
          window.clarity?.("stop");
          window.location.reload();
        }
        return;
      }
      if (existing) return;
      if (!window.clarity) {
        const queue: ClarityQueue = (...args: unknown[]) => { (queue.q ??= []).push(args); };
        window.clarity = queue;
      }
      window.clarity("consentv2", { ad_Storage: "granted", analytics_Storage: "granted" });
      const script = document.createElement("script");
      script.id = SCRIPT_ID;
      script.async = true;
      script.src = "https://www.clarity.ms/tag/" + projectId;
      document.head.appendChild(script);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === ANALYTICS_CONSENT_STORAGE_KEY || event.key === null) sync();
    };
    sync();
    window.addEventListener("monitoria:measurement-consent", sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("monitoria:measurement-consent", sync);
      window.removeEventListener("storage", onStorage);
    };
  }, [projectId]);

  return null;
}

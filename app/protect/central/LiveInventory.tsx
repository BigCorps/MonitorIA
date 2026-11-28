"use client";

import { createContext, useContext, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";

const InventoryClock = createContext(0);

export function LiveInventory({ measuredAt, refreshEnabled, children }: {
  measuredAt: number; refreshEnabled: boolean; children: ReactNode;
}) {
  const router = useRouter();
  const [clock, setClock] = useState({ measuredAt, elapsed: 0 });
  const [pending, startRefresh] = useTransition();
  const lastRefresh = useRef(0);

  useEffect(() => {
    const started = performance.now();
    const update = () => setClock({ measuredAt, elapsed: performance.now() - started });
    const tick = window.setInterval(update, 5_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", update);
    };
  }, [measuredAt]);

  useEffect(() => {
    if (!refreshEnabled || pending) return;
    const refresh = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine || performance.now() - lastRefresh.current < 30_000) return;
      if (document.querySelector("form[data-protect-editing]:focus-within")) return;
      lastRefresh.current = performance.now();
      startRefresh(() => router.refresh());
    };
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshEnabled, pending, router]);

  return <InventoryClock.Provider value={measuredAt + (clock.measuredAt === measuredAt ? clock.elapsed : 0)}>
    {children}
  </InventoryClock.Provider>;
}

export function CurrentProtectStatus({ until, current, stale }: { until: number; current: string; stale: string }) {
  return useContext(InventoryClock) < until ? current : stale;
}


export function ProtectValidUntil({ until, children, expired }: { until: number; children: ReactNode; expired: ReactNode }) {
  return useContext(InventoryClock) < until ? children : expired;
}

export function ProtectTimeLeft({ until }: { until: number }) {
  const now = useContext(InventoryClock);
  const minutes = Math.max(1, Math.ceil((until - now) / 60_000));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  return days > 0 ? <>{days} d e {hours % 24} h</>
    : hours > 0 ? <>{hours} h e {minutes % 60} min</>
      : <>{minutes} min</>;
}

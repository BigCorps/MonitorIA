"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

const InventoryClock = createContext(0);

export function LiveInventory({ measuredAt, refreshEnabled, children }: {
  measuredAt: number; refreshEnabled: boolean; children: ReactNode;
}) {
  const router = useRouter();
  const [clock, setClock] = useState({ measuredAt, elapsed: 0 });

  useEffect(() => {
    const started = performance.now();
    const update = () => setClock({ measuredAt, elapsed: performance.now() - started });
    const tick = window.setInterval(update, 5_000);
    const refresh = refreshEnabled ? window.setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine) router.refresh();
    }, 30_000) : undefined;
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(refresh);
      document.removeEventListener("visibilitychange", update);
    };
  }, [measuredAt, refreshEnabled, router]);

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

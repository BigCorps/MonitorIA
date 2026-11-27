"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";

const InventoryClock = createContext(0);

export function LiveInventory({ measuredAt, children }: { measuredAt: number; children: ReactNode }) {
  const router = useRouter();
  const [clock, setClock] = useState({ measuredAt, elapsed: 0 });

  useEffect(() => {
    const started = performance.now();
    const update = () => setClock({ measuredAt, elapsed: performance.now() - started });
    const tick = window.setInterval(update, 5_000);
    const refresh = window.setInterval(() => {
      if (document.visibilityState === "visible" && navigator.onLine) router.refresh();
    }, 30_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(refresh);
      document.removeEventListener("visibilitychange", update);
    };
  }, [measuredAt, router]);

  return <InventoryClock.Provider value={measuredAt + (clock.measuredAt === measuredAt ? clock.elapsed : 0)}>
    {children}
  </InventoryClock.Provider>;
}

export function CurrentProtectStatus({ until, current, stale }: { until: number; current: string; stale: string }) {
  return useContext(InventoryClock) < until ? current : stale;
}

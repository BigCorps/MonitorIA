"use client";

import { createContext, useContext, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import periodStyles from "@/app/dashboard/overview.module.css";
import styles from "../protect.module.css";
import { createClient } from "@/src/lib/supabase/client";

const InventoryClock = createContext(0);
const RealtimeStatus = createContext(false);

export function LiveInventory({ measuredAt, refreshEnabled, children, organizationId }: {
  measuredAt: number; refreshEnabled: boolean; children: ReactNode; organizationId?: string;
}) {
  const router = useRouter();
  const [clock, setClock] = useState({ measuredAt, elapsed: 0 });
  const [pending, startRefresh] = useTransition();
  const lastRefresh = useRef(0);
  const [connected, setConnected] = useState(false);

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

  useEffect(() => {
    if (!organizationId) return;
    const supabase = createClient();
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refreshSoon = () => {
      if (!active || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!active || document.visibilityState !== "visible" || !navigator.onLine ||
            document.querySelector("form[data-protect-editing]:focus-within")) return;
        lastRefresh.current = performance.now();
        startRefresh(() => router.refresh());
      }, 5_000);
    };
    const channel = supabase.channel("protect-dashboard:" + organizationId);
    for (const table of ["protect_devices", "protect_occurrences", "protect_health_incidents"]) {
      for (const event of ["INSERT", "UPDATE"] as const) channel.on("postgres_changes", {
        event, schema: "public", table, filter: "organization_id=eq." + organizationId,
      }, refreshSoon);
    }
    channel.subscribe(status => {
      if (!active) return;
      setConnected(status === "SUBSCRIBED");
      if (status === "SUBSCRIBED") refreshSoon();
    });
    return () => { active = false; if (timer) clearTimeout(timer); void supabase.removeChannel(channel); };
  }, [organizationId, router]);

  return <InventoryClock.Provider value={measuredAt + (clock.measuredAt === measuredAt ? clock.elapsed : 0)}>
    <RealtimeStatus.Provider value={connected}>{children}</RealtimeStatus.Provider>
  </InventoryClock.Provider>;
}

export function ProtectRealtimeStatus() {
  const connected = useContext(RealtimeStatus);
  return <span role="status" style={{fontSize: ".8rem", fontWeight: 600, color: "#237965"}}>{connected ? "● Em tempo real" : "Atualização automática"}</span>;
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


// Uses the same server-aligned clock as the rest of the Protect dashboard.
export function ProtectPeriodBanner({ name, plan, until, expiresLabel, href }: {
  name: string; plan: string; until: number; expiresLabel: string; href: string;
}) {
  const now = useContext(InventoryClock);
  const expired = until <= now;
  return (
    <section className={`${periodStyles.periodBanner} ${styles.protectPeriodBanner}`} data-urgent={until - now <= 24 * 60 * 60 * 1000} aria-label={"Vigência do plano Protect: " + name}>
      <div className={periodStyles.periodBannerCopy}>
        <span>{expired ? "Plano Protect vencido" : "Vigência do plano Protect"} · {name} · {plan}</span>
        <p>{expired ? "Venceu em" : "Vencimento em"} {expiresLabel} (horário de Brasília)</p>
      </div>
      <div className={periodStyles.periodBannerActions}>
        <div className={periodStyles.periodTimer}>
          <small>Tempo restante</small>
          <strong className={periodStyles.periodRemaining}>{expired ? "Prazo encerrado" : <ProtectTimeLeft until={until}/>}</strong>
        </div>
        <Link href={href}>Ver plano</Link>
      </div>
    </section>
  );
}

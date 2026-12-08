"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/src/lib/supabase/client";
import styles from "./events-realtime-refresh.module.css";

type Props = {
  organizationId: string;
  autoDateRange?: boolean;
  automaticFromDate?: string;
  automaticToDate?: string;
  pdvMonitoringEnabled?: boolean;
  localPdvRealtimeEnabled?: boolean;
  context?: "timeline" | "overview";
  selectedCameraIds?: readonly string[];
  historicalPage?: boolean;
};
type RealtimeState = "connecting" | "live" | "updating" | "offline";
const REFRESH_DEBOUNCE_MS = 1400;
const SAFETY_POLL_MS = 60_000;
const MIN_REFRESH_GAP_MS = 5_000;

export function EventsRealtimeRefresh({
  organizationId,
  autoDateRange = false,
  automaticFromDate,
  automaticToDate,
  pdvMonitoringEnabled = false,
  localPdvRealtimeEnabled = false,
  context = "timeline",
  selectedCameraIds,
  historicalPage = false,
}: Props) {
  const router = useRouter();
  const cameraScope=(selectedCameraIds??[]).slice().sort().join(",");
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subscribedRef = useRef(false);
  const [state, setState] = useState<RealtimeState>("connecting");

  useEffect(() => {
    if (!automaticFromDate || !automaticToDate) return;
    const form = document.getElementById("events-filter-form") as HTMLFormElement | null;
    if (!form) return;

    const fromInput = form.elements.namedItem("from") as HTMLInputElement | null;
    const toInput = form.elements.namedItem("to") as HTMLInputElement | null;
    const rangeInput = form.elements.namedItem("range") as HTMLInputElement | null;
    if (!fromInput || !toInput || !rangeInput) return;

    const syncRangeMode = () => {
      rangeInput.value =
        fromInput.value === automaticFromDate && toInput.value === automaticToDate
          ? "auto"
          : "custom";
    };

    fromInput.addEventListener("change", syncRangeMode);
    toInput.addEventListener("change", syncRangeMode);
    syncRangeMode();

    return () => {
      fromInput.removeEventListener("change", syncRangeMode);
      toInput.removeEventListener("change", syncRangeMode);
    };
  }, [automaticFromDate, automaticToDate]);

  useEffect(() => {
    if (!autoDateRange) return;
    if (!searchParams.has("from") && !searchParams.has("to")) return;

    const params = new URLSearchParams(searchParams.toString());
    params.delete("from");
    params.delete("to");
    params.delete("range");
    params.delete("page");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [autoDateRange, pathname, router, searchParams]);

  useEffect(() => {
    const supabase = createClient();
    const allowed=new Set(cameraScope.split(",").filter(Boolean));
    let active = true;
    subscribedRef.current = false;
    let dirty = false;
    let lastRefresh = Date.now();

    function refreshIfVisible() {
      if (!active || historicalPage || document.visibilityState !== "visible" || !navigator.onLine) return;
      if (Date.now() - lastRefresh < MIN_REFRESH_GAP_MS) return;
      dirty = false;
      lastRefresh = Date.now();
      router.refresh();
    }

    function refreshSoon() {
      if (!active) return;
      dirty = true;
      if(historicalPage){if(subscribedRef.current)setState("live");return;}
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      if (timerRef.current) return;
      if(subscribedRef.current)setState("updating");
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (!active) return;
        refreshIfVisible();
        if (document.visibilityState === "visible" && navigator.onLine && subscribedRef.current) setState("live");
      }, Math.max(REFRESH_DEBOUNCE_MS, MIN_REFRESH_GAP_MS - (Date.now() - lastRefresh)));
    }

    const onEvent=(payload:{new:Record<string,unknown>})=>{
      const id=payload.new?.camera_id;
      if(allowed.size&&typeof id==="string"&&!allowed.has(id))return;
      refreshSoon();
    };
    const channel = supabase
      .channel(`events-timeline:${organizationId}`)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "events",
        filter: `organization_id=eq.${organizationId}`,
      }, onEvent)
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "events",
        filter: `organization_id=eq.${organizationId}`,
      }, onEvent);
    if (localPdvRealtimeEnabled) {
      channel.on("postgres_changes", {
        event: "*", schema: "public", table: "pdv_timeline_revisions",
        filter: `organization_id=eq.${organizationId}`,
      }, refreshSoon);
    }
    channel.subscribe((status: string) => {
        if (!active) return;
        if (status === "SUBSCRIBED") { subscribedRef.current = true; refreshSoon(); return void setState("live"); }
        if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
          subscribedRef.current = false;
          setState("offline");
        }
      });

    // Realtime é a via principal. Este poll é apenas uma rede de segurança
    // para uma aba que perdeu uma mensagem do canal. O poll antigo de 8 s
    // fazia refresh constante mesmo sem nada pendente e rearmava prefetches
    // de dezenas de cards.
    const safetyPoll = window.setInterval(() => {
      if (!active || document.visibilityState !== "visible") return;
      refreshIfVisible();
    }, pdvMonitoringEnabled ? 30_000 : SAFETY_POLL_MS);

    const onVisibility = () => {
      if (!active) return;
      if (document.visibilityState !== "visible") {
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = null;
        return;
      }
      if (dirty || Date.now() - lastRefresh >= MIN_REFRESH_GAP_MS) refreshSoon();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", refreshSoon);
    window.addEventListener("offline", onOffline);
    function onOffline() { if (active) setState("offline"); }

    return () => {
      active = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      subscribedRef.current = false;
      window.clearInterval(safetyPoll);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", refreshSoon);
      window.removeEventListener("offline", onOffline);
      void supabase.removeChannel(channel);
    };
  }, [organizationId, router, pdvMonitoringEnabled, localPdvRealtimeEnabled, cameraScope, historicalPage]);

  const label = state === "live"
    ? "Sincronizado"
    : state === "updating"
      ? "Atualizando"
      : state === "offline"
        ? "Atualizar"
        : "Conectando";

  return (
    <button
      type="button"
      aria-label={context === "overview" ? `Acontecimentos recentes: ${label}. Clique para atualizar agora.` : undefined}
      className={styles.status}
      data-state={state}
      onClick={() => {
        setState("updating");
        router.refresh();
        window.setTimeout(() => setState(subscribedRef.current ? "live" : "offline"), 450);
      }}
      title={state === "offline"
        ? "Conexão de atualização interrompida. Clique para consultar os acontecimentos agora."
        : context === "overview"
          ? "Atualizações automáticas dos acontecimentos recentes. Este indicador não informa se a câmera está online."
          : "A linha do tempo acompanha recebimento e conclusão das análises"}
    >
      <span aria-hidden="true" />
      {label}
    </button>
  );
}

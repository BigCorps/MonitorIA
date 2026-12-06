import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/src/lib/supabase/admin";

export type CommercialEvent = {
  id: string;
  event_key: string;
  event_name: string;
  source_type: string;
  source_id: string;
  organization_id: string | null;
  invoice_id: string | null;
  value_cents: number | null;
  currency: string;
  occurred_at: string;
  measurement_consent: boolean;
  attributes: Record<string, unknown> | null;
};

type MetaPayload = {
  event_name: string;
  event_time: number;
  event_id: string;
  event_source_url: string;
  action_source: "website" | "other";
  user_data: Record<string, string>;
  custom_data?: Record<string, string | number>;
};

function isProtectFunnelEvent(event: CommercialEvent) {
  return (event.source_type === "protect_downloads" && event.event_name === "Lead") ||
    (event.source_type === "protect_site_demonstrations" && event.event_name === "StartTrial") ||
    (event.source_type === "protect_onboarding_profiles" && event.event_name === "CompleteRegistration");
}

/** Retorna somente IDs com consentimento de medição explícito. */
async function getMatchingData(event: CommercialEvent): Promise<Record<string, string>> {
  if (!event.measurement_consent) return {};
  if (isProtectFunnelEvent(event)) {
    const a = event.attributes ?? {};
    const matching: Record<string,string> = {};
    if (typeof a.em === "string" && /^[a-f0-9]{64}$/.test(a.em)) matching.em = a.em;
    for (const key of ["fbp","fbc"]) {
      const value = a[key];
      if (typeof value === "string" && /^fb\.[0-9]+\.[0-9]+\.[A-Za-z0-9_-]+$/.test(value) && value.length <= 550) matching[key] = value;
    }
    if (event.source_type === "protect_downloads" && typeof a.client_user_agent === "string" && a.client_user_agent.length <= 512 && a.client_user_agent.length > 0) matching.client_user_agent = a.client_user_agent;
    return matching;
  }
  const admin = createAdminClient();
  let sourceId = event.source_type === "marketing_lead_qualifications"
    ? event.source_id : null;
  let sourceKind = sourceId ? "qualification" : null;
  if (!sourceId && event.organization_id) {
    const { data: link, error } = await admin.from("marketing_commercial_links")
      .select("lead_source,lead_id,measurement_consent")
      .eq("organization_id", event.organization_id)
      .eq("measurement_consent", true)
      .order("linked_at", { ascending: false })
      .limit(1).maybeSingle();
    if (error || !link) return {};
    sourceId = link.lead_id;
    sourceKind = link.lead_source;
  }
  if (!sourceId || sourceKind !== "qualification") return {};
  const { data: lead, error } = await admin.from("marketing_lead_qualifications")
    .select("lead_email,measurement_consent,fbp,fbc")
    .eq("id", sourceId).maybeSingle();
  if (error || !lead?.measurement_consent) return {};
  const matching: Record<string, string> = {};
  if (typeof lead.lead_email === "string" && lead.lead_email.includes("@")) {
    matching.em = createHash("sha256")
      .update(lead.lead_email.trim().toLowerCase()).digest("hex");
  }
  if (typeof lead.fbp === "string" && /^fb\.1\.\d+\.[\w-]+$/.test(lead.fbp)) {
    matching.fbp = lead.fbp;
  }
  if (typeof lead.fbc === "string" && /^fb\.1\.\d+\.[\w-]+$/.test(lead.fbc)) {
    matching.fbc = lead.fbc;
  }
  return matching;
}

export async function buildMetaCapiEvent(event: CommercialEvent): Promise<MetaPayload | null> {
  if (!event.measurement_consent) return null;
  if (!["Lead","CompleteRegistration","StartTrial","Purchase"].includes(event.event_name)) return null;
  const seconds = Math.floor(new Date(event.occurred_at).getTime() / 1000);
  if (!Number.isFinite(seconds) || seconds > Math.floor(Date.now() / 1000) + 120) return null;
  // A Meta não recebe eventos com mais de sete dias de atraso.
  if (seconds < Math.floor(Date.now() / 1000) - 7 * 86400) return null;
  const user_data = await getMatchingData(event);
  if (Object.keys(user_data).length === 0) return null;
  const urls: Record<string, string> = {
    Lead: event.source_type === "protect_downloads" ? "https://monitoria.cam/protect" : event.source_type === "vip_lead_requests"
      ? "https://vip.monitoria.cam/" : "https://monitoria.cam/teste",
    CompleteRegistration: event.source_type === "protect_onboarding_profiles" ? "https://monitoria.cam/protect/start" : "https://monitoria.cam/onboarding",
    StartTrial: event.source_type === "protect_site_demonstrations" ? "https://monitoria.cam/protect" : "https://monitoria.cam/dashboard/trial",
    Purchase: "https://monitoria.cam/dashboard/billing",
  };
  return {
    event_name: event.event_name,
    event_time: seconds,
    event_id: event.event_key,
    action_source: event.source_type === "protect_site_demonstrations" ? "other" : "website",
    event_source_url: urls[event.event_name],
    user_data,
    ...(isProtectFunnelEvent(event) ? { custom_data: { content_name: event.source_type === "protect_downloads" ? "download_protect" : event.source_type === "protect_site_demonstrations" ? "trial_protect" : "MonitorIA Protect", content_category: "monitoria_protect" } } : {}),
    ...(event.event_name === "Purchase" && event.value_cents != null
      ? { custom_data: {
          currency: event.currency || "BRL",
          value: Number((event.value_cents / 100).toFixed(2)),
          order_id: event.invoice_id || event.source_id,
        } } : {}),
  };
}

/**
 * Isolamento: nunca executa sem flag e credenciais de servidor.
 * O token não entra na URL, nos logs ou na resposta HTTP pública.
 */
export async function sendMetaCapiEvent(event: CommercialEvent) {
  const pixelId = process.env.META_CAPI_PIXEL_ID?.trim()
    || process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim() || "2531880573994524";
  const token = process.env.META_CAPI_ACCESS_TOKEN?.trim();
  if (process.env.MONITORIA_META_CAPI_ENABLED !== "true" || !pixelId || !token) {
    return { ok: false as const, reason: "meta_not_configured", httpStatus: 0 };
  }
  if (!/^\d{8,25}$/.test(pixelId) || (isProtectFunnelEvent(event) && pixelId !== "2531880573994524")) {
    return { ok: false as const, reason: "meta_bad_pixel_id", httpStatus: 0 };
  }
  const graphVersion = process.env.META_CAPI_GRAPH_VERSION || "v25.0";
  if (!/^v\d+\.\d+$/.test(graphVersion)) {
    return { ok: false as const, reason: "meta_bad_graph_version", httpStatus: 0 };
  }
  const payload = await buildMetaCapiEvent(event);
  if (!payload) return { ok: false as const, reason: "meta_no_eligible_consent", httpStatus: 0 };
  try {
    const response = await fetch(
      `https://graph.facebook.com/${graphVersion}/${pixelId}/events`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          data: [payload],
          ...(process.env.META_CAPI_TEST_EVENT_CODE
            ? { test_event_code: process.env.META_CAPI_TEST_EVENT_CODE } : {}),
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(12000),
      },
    );
    const body = await response.json().catch(() => null);
    const received = typeof body?.events_received === "number" ? body.events_received : null;
    const errorCode = typeof body?.error?.code === "number" ? body.error.code : null;
    const trace = body?.fbtrace_id ?? body?.error?.fbtrace_id;
    console.info("meta_capi_result", {
      event_id: payload.event_id, event_name: payload.event_name, pixel_id: pixelId,
      http_status: response.status, events_received: received, graph_error_code: errorCode,
      fbtrace_id: typeof trace === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(trace) ? trace : null,
    });
    if (!response.ok || received !== 1) return {
      ok: false as const, reason: !response.ok ? `meta_http_${response.status}` : "meta_not_accepted", httpStatus: response.status,
    };
    return { ok: true as const, reason: "accepted", httpStatus: response.status };
  } catch {
    console.warn("meta_capi_transport_failed", {event_id: event.event_key});
    return { ok: false as const, reason: "meta_transport_failed", httpStatus: 0 };
  }
}

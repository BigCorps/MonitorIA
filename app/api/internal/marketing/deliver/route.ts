import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { sendMetaCapiEvent, type CommercialEvent } from "@/src/lib/marketing/meta-capi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || secret.length < 16) return false;
  const a = createHash("sha256").update(request.headers.get("authorization") || "").digest();
  const b = createHash("sha256").update(`Bearer ${secret}`).digest();
  return timingSafeEqual(a, b);
}

async function deliver(request: Request, protectOnly: boolean) {
  if (!authorized(request)) return NextResponse.json({ error: "Acesso não autorizado." }, { status: 401 });
  // Não permite que um Preview escreva na fila de produção.
  const enabled = process.env.MONITORIA_META_CAPI_ENABLED === "true";
  const tokenConfigured = Boolean(process.env.META_CAPI_ACCESS_TOKEN?.trim());
  const production = process.env.VERCEL_ENV === "production";
  if (protectOnly) console.info("meta_capi_runtime", {product:"monitoria_protect",enabled,token_configured:tokenConfigured,production,pixel_id:(process.env.META_CAPI_PIXEL_ID?.trim() || process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim() || "2531880573994524") === "2531880573994524" ? "2531880573994524" : "different_pixel",test_mode:Boolean(process.env.META_CAPI_TEST_EVENT_CODE?.trim())});
  if (!production || !enabled || !tokenConfigured) {
    return NextResponse.json({ enabled: false, delivered: 0 });
  }

  const admin = createAdminClient();
  const now = new Date().toISOString();
  // Recuperação de execuções interrompidas após dez minutos, sem fila infinita.
  const cutoff = new Date(Date.now() - 10 * 60000).toISOString();
  let stale = admin.from("marketing_delivery_outbox")
    .select("id,marketing_commercial_events!inner(source_type)")
    .eq("destination","meta").eq("status","processing").lt("claimed_at",cutoff);
  if (protectOnly) stale = stale.in("marketing_commercial_events.source_type",["protect_onboarding_profiles","protect_downloads","protect_site_demonstrations"]);
  const {data: staleJobs} = await stale.limit(100);
  if (staleJobs?.length) await admin.from("marketing_delivery_outbox")
    .update({status:"pending",claimed_at:null,updated_at:now})
    .in("id",staleJobs.map(j=>j.id)).eq("status","processing").lt("claimed_at",cutoff);
  let dueQuery = admin.from("marketing_delivery_outbox")
    .select("id,commercial_event_id,attempts,marketing_commercial_events!inner(source_type)")
    .eq("destination", "meta")
    .eq("status", "pending")
    .lte("next_attempt_at", now);
  if (protectOnly) dueQuery = dueQuery.in("marketing_commercial_events.source_type",["protect_onboarding_profiles","protect_downloads","protect_site_demonstrations"]);
  const {data: due,error} = await dueQuery.order("next_attempt_at", { ascending: true })
    .limit(4);
  if (error) {
    console.error("marketing_delivery_list", error.code);
    return NextResponse.json({ error: "Falha ao consultar fila." }, { status: 503 });
  }
  let delivered = 0;
  let deferred = 0;
  let disabled = 0;
  for (const job of due || []) {
    // A reivindicação condicional impede que execuções paralelas enviem o mesmo item.
    const { data: claimed, error: claimError } = await admin
      .from("marketing_delivery_outbox")
      .update({ status: "processing", claimed_at: new Date().toISOString() })
      .eq("id", job.id).eq("status", "pending")
      .select("id").maybeSingle();
    if (claimError || !claimed) continue;
    const { data: event, error: eventError } = await admin
      .from("marketing_commercial_events")
      .select("id,event_key,event_name,source_type,source_id,organization_id,invoice_id,value_cents,currency,occurred_at,measurement_consent,attributes")
      .eq("id", job.commercial_event_id).maybeSingle();
    const result = event && !eventError
      ? await sendMetaCapiEvent(event as CommercialEvent)
      : { ok: false as const, reason: "commercial_event_unavailable", httpStatus: 0 };

    if (result.ok) {
      const { error: deliveredError } = await admin.from("marketing_delivery_outbox")
        .update({ status: "delivered", attempts: job.attempts + 1,
          last_error_code: null, last_http_status: result.httpStatus,
          delivered_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("id", job.id).eq("status", "processing");
      if (!deliveredError) delivered += 1;
      continue;
    }
    if (result.reason === "meta_no_eligible_consent") {
      await admin.from("marketing_delivery_outbox")
        .update({ status: "disabled", last_error_code: result.reason,
          attempts: job.attempts + 1, updated_at: new Date().toISOString() })
        .eq("id", job.id).eq("status", "processing");
      disabled += 1;
      continue;
    }
    const attempts = job.attempts + 1;
    const terminal = attempts >= 8 || result.reason === "meta_bad_pixel_id";
    const nextAttempt = new Date(Date.now() + Math.min(1440, 2 ** attempts) * 60000);
    await admin.from("marketing_delivery_outbox")
      .update({
        status: terminal ? "failed" : "pending",
        attempts,
        next_attempt_at: nextAttempt.toISOString(),
        last_http_status: result.httpStatus,
        last_error_code: result.reason,
        claimed_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", job.id).eq("status", "processing");
    deferred += 1;
  }
  return NextResponse.json({ enabled: true, delivered, deferred, disabled });
}
export async function POST(request: Request) { return deliver(request,false); }
export async function GET(request: Request) { return deliver(request,true); }

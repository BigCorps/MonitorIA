import { reconcilePendingCardPayments } from "@/src/lib/billing/infinitepay-card";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { protectPixPreviewOrganization } from "@/src/protect/payments";
import { NextResponse, type NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(
    secret &&
      secret.length >= 16 &&
      request.headers.get("authorization") === `Bearer ${secret}`,
  );
}

export async function GET(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401 },
    );
  }

  if (process.env.VERCEL_ENV !== "production" && process.env.MONITORIA_PROTECT_PIX_RECONCILIATION_PREVIEW === "true") {
    const organization = protectPixPreviewOrganization();
    const headers = { "Cache-Control": "no-store" };
    if (!organization) return NextResponse.json({ ok: true, status: "off" }, { headers });
    try {
      const { data, error } = await createAdminClient().functions.invoke("monitoria-protect-pix", {
        body: { action: "reconcile", organization }, signal: AbortSignal.timeout(45_000),
      });
      if (error || data?.status !== "processed") throw new Error("protect_reconciliation_unavailable");
      return NextResponse.json({ ok: true, status: "processed", checked: data.checked,
        confirmed: data.confirmed, review: data.review, unavailable: data.unavailable }, { headers });
    } catch {
      return NextResponse.json({ ok: false, error: "protect_reconciliation_unavailable" }, { status: 503, headers });
    }
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRole) {
    return NextResponse.json(
      { ok: false, error: "supabase_not_configured" },
      { status: 500 },
    );
  }

  try {
    // Card reconciliation must continue even during a Banco Inter outage.
    const cardPromise = reconcilePendingCardPayments().catch((error) => {
      console.error("Conciliação InfinitePay:", error instanceof Error ? error.message : String(error));
      return { scanned: 0, paid: 0, error: "card_reconciliation_failed" };
    });
    const response = await fetch(
      `${supabaseUrl}/functions/v1/monitoria-process-billing`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${serviceRole}`,
          apikey: serviceRole,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ source: "vercel-cron" }),
        cache: "no-store",
        signal: AbortSignal.timeout(50000),
      },
    );

    const payload = await response.json().catch(() => ({
      success: false,
      error: "invalid_edge_response",
    }));

    if (!response.ok) {
      console.error("Cron de cobrança falhou:", payload);
      return NextResponse.json(
        { ok: false, edge: payload, card: await cardPromise },
        { status: response.status },
      );
    }

    const card = await cardPromise;

    return NextResponse.json(
      { ok: true, edge: payload, card },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error(
      "Falha ao executar cron de cobrança:",
      error instanceof Error ? error.message : String(error),
    );

    return NextResponse.json(
      { ok: false, error: "billing_cron_failed" },
      { status: 500 },
    );
  }
}

import { scheduledRollup } from "@/src/lib/scheduled-rollup";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";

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

function monthOnly(value: Date) {
  return `${value.toISOString().slice(0, 7)}-01`;
}

export async function GET(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const supabase = createAdminClient();
  const outcome = await scheduledRollup(supabase, "ai-usage");
  if (outcome.state === "failed") {
    return NextResponse.json({ ok: false, error: "ai_usage_rollup_failed" }, { status: 500 });
  }
  if (outcome.state !== "completed") {
    return NextResponse.json({ ok: true, skipped: outcome.state }, { headers: { "Cache-Control": "no-store" } });
  }
  const rollup = outcome.result;
  const now = new Date(outcome.slot);
  const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const alertResults = [];
  for (const month of [now, previousMonth]) {
    alertResults.push(await supabase.rpc("refresh_monitoria_ai_cost_alerts", {
      p_month: monthOnly(month),
    }));
  }

  const alertError = alertResults.find((result) => result.error)?.error;
  if (alertError) {
    console.error("Falha ao atualizar alertas de IA:", alertError.code);
    return NextResponse.json(
      { ok: false, error: "ai_cost_alert_refresh_failed", rollup },
      { status: 500 },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      rollup,
      currentMonthAlerts: alertResults[0].data,
      previousMonthAlerts: alertResults[1].data,
      executedAt: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

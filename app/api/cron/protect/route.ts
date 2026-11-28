import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { runProtectAlertCycle } from "@/src/protect/alert-worker";
import { protectPixOrganization } from "@/src/protect/payments";
import { protectProductionEnabled } from "@/src/protect/release";
import { protectAlertOrganization } from "@/src/protect/alerts";
import { runDailyReportCycle } from "@/src/daily-reports/worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const json = (body: object, status = 200) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret ?? ""}`);
  if (!secret || secret.length < 16 || expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }
  if (!protectProductionEnabled()) return json({ ok: true, status: "off" });

  const organization = protectPixOrganization();
  const reportOrganization = protectAlertOrganization();
  const [alerts, payments, reports] = await Promise.allSettled([
    runProtectAlertCycle(),
    organization && process.env.MONITORIA_PROTECT_PIX_RECONCILIATION_RELEASE_ENABLED === "true"
      ? reconcile(organization) : Promise.resolve("off"),
    reportOrganization && process.env.MONITORIA_PROTECT_REPORTS_RELEASE_ENABLED === "true" &&
      process.env.MONITORIA_DAILY_REPORTS_ENABLED === "true"
      ? runDailyReportCycle({ organizationId: reportOrganization, testUserId: process.env.MONITORIA_PROTECT_REPORTS_RELEASE_USER?.trim() }).then(() => "processed")
      : Promise.resolve("off"),
  ]);
  const complete = alerts.status === "fulfilled" && payments.status === "fulfilled" && reports.status === "fulfilled";
  return json({
    ok: complete,
    alerts: alerts.status === "fulfilled" ? alerts.value.status : "unavailable",
    payments: payments.status === "fulfilled" ? payments.value : "unavailable",
    reports: reports.status === "fulfilled" ? reports.value : "unavailable",
  }, complete ? 200 : 503);
}

async function reconcile(organization: string) {
  const { data, error } = await createAdminClient().functions.invoke("monitoria-protect-pix", {
    body: { action: "reconcile", organization }, signal: AbortSignal.timeout(45_000),
  });
  if (error || data?.status !== "processed") throw new Error("protect_reconciliation_unavailable");
  return "processed";
}

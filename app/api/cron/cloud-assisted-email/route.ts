import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { isCloudAssistedBackendActive } from "@/src/cloud-assisted/activation";
import { deliverCloudAssistedAlert } from "@/src/lib/cloud-assisted-notification";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Recovery only: Resend transient failures must not hide a customer's request. */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || secret.length < 16 ||
      request.headers.get("authorization") !== "Bearer " + secret) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  if (!isCloudAssistedBackendActive()) {
    return NextResponse.json({ ok: true, skipped: "cloud_assisted_disabled" });
  }
  const admin = createAdminClient();
  const staleBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data: rows, error } = await admin.from("cloud_assisted_requests")
    .select("id")
    .or("email_status.eq.pending,email_status.eq.failed,and(email_status.eq.sending,email_claimed_at.lt." + staleBefore + ")")
    .order("created_at", { ascending: true })
    .limit(6);
  if (error) {
    console.error("[cloud-assisted] email scan failed:", error.code);
    return NextResponse.json({ ok: false, error: "scan_failed" }, { status: 503 });
  }
  let sent = 0, failed = 0, skipped = 0;
  for (const row of rows ?? []) {
    const outcome = await deliverCloudAssistedAlert(row.id);
    if (outcome.status === "sent") sent += 1;
    else if (outcome.status === "failed") failed += 1;
    else skipped += 1;
  }
  return NextResponse.json({ ok: true, scanned: rows?.length ?? 0, sent, failed, skipped });
}

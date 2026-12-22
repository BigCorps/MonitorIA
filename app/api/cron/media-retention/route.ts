import { cleanupExpiredDirectGrants } from "@/src/lib/event-direct-upload";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { cleanupOrphanMedia, cleanupUnpaidMedia } from "@/src/lib/media-retention";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

function authorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret && secret.length >= 16
    && request.headers.get("authorization") === `Bearer ${secret}`);
}

export async function GET(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const admin = createAdminClient();
  const now = new Date().toISOString();
  const orphanCleanup = await cleanupOrphanMedia(admin);
  const unpaidMediaCleanup = await cleanupUnpaidMedia(admin, now);
  // Keep the original physical quota and cleanup_after. Never release an
  // unexpired grant just because the client already received an ACK.
  const directUploadRetention = await cleanupExpiredDirectGrants(admin)
    .catch(() => ({status:"unavailable",deleted:0}));
  const missing = directUploadRetention.status === "not_installed" &&
    (process.env.MONITORIA_EVENT_DIRECT_PILOT_ENABLED === "1" ||
     process.env.MONITORIA_EVENT_DIRECT_PRODUCTION_ENABLED === "1");
  const ok = !orphanCleanup.failure && !unpaidMediaCleanup.failure &&
    directUploadRetention.status !== "unavailable" && !missing;
  if (!ok) {
    console.error("media-retention-cleanup-partial", {
      directStatus: directUploadRetention.status,
      orphanError: orphanCleanup.failure,
      unpaidError: unpaidMediaCleanup.failure,
    });
  }
  return NextResponse.json({
    ok,
    orphanCleanup,
    unpaidMediaCleanup,
    directUploadRetention,
    executedAt: now,
  }, { status: ok ? 200 : 207, headers: { "Cache-Control": "no-store" } });
}

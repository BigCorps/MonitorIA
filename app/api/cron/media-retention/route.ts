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
  const ok = !orphanCleanup.failure && !unpaidMediaCleanup.failure;
  if (!ok) {
    console.error("media-retention-cleanup-partial", {
      orphanError: orphanCleanup.failure,
      unpaidError: unpaidMediaCleanup.failure,
    });
  }
  return NextResponse.json({
    ok,
    orphanCleanup,
    unpaidMediaCleanup,
    executedAt: now,
  }, { status: ok ? 200 : 207, headers: { "Cache-Control": "no-store" } });
}

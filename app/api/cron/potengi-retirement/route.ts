import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";

// One-time retirement of the two explicitly identified Potengi test cameras.
// Never delete an organization, a live camera, or a non-Potengi asset.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

const ORGANIZATION = "389ebb56-fe15-440c-8ae6-7adeae1547c2";
const CAMERAS = [
  "0a9a26c1-4c81-4596-a104-959ce305e355",
  "ca1e78ff-75f5-4696-8f79-ec443126cd38",
] as const;
const CLOUD_AGENT = "183d585a-29d4-4fe7-842f-4c7451bd8b2d";
const BUCKETS = new Set(["event-clips", "event-keyframes", "analysis-frames", "preserved-clips"]);

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const admin = createAdminClient();
  const [{ data: cameras, error: cameraError }, { data: agent, error: agentError }] = await Promise.all([
    admin.from("cameras").select("id,status,organization_id")
      .eq("organization_id", ORGANIZATION).in("id", [...CAMERAS]),
    admin.from("agents").select("id,status,organization_id")
      .eq("id", CLOUD_AGENT).eq("organization_id", ORGANIZATION).maybeSingle(),
  ]);
  if (cameraError || agentError || cameras?.length !== 2 ||
    cameras.some((c) => c.status !== "disabled") ||
    !agent || agent.status !== "disabled") {
    return NextResponse.json({ ok: false, error: "retirement_guard_not_met" }, { status: 409 });
  }
  let deleted = 0;
  let failed: string | null = null;
  for (let batch = 0; batch < 10; batch++) {
    const { data, error } = await admin.from("storage_assets")
      .select("id,camera_id,bucket,storage_path")
      .eq("organization_id", ORGANIZATION)
      .in("camera_id", [...CAMERAS])
      .in("bucket", [...BUCKETS])
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .limit(100);
    if (error) { failed = "asset_listing_failed"; break; }
    const rows = data ?? [];
    if (!rows.length) break;
    if (rows.some((r) => !BUCKETS.has(r.bucket) ||
      !CAMERAS.includes(r.camera_id as (typeof CAMERAS)[number]) ||
      !r.storage_path.startsWith(`${ORGANIZATION}/`))) {
      failed = "asset_scope_mismatch";
      break;
    }
    const byBucket = new Map<string, typeof rows>();
    for (const item of rows) {
      byBucket.set(item.bucket, [...(byBucket.get(item.bucket) ?? []), item]);
    }
    for (const [bucket, group] of byBucket) {
      const { error: storageError } = await admin.storage.from(bucket).remove(group.map((r) => r.storage_path));
      if (storageError) { failed = "storage_delete_failed"; break; }
      const { data: updated, error: updateError } = await admin.from("storage_assets")
        .update({ status: "deleted", deleted_at: new Date().toISOString() })
        .in("id", group.map((r) => r.id))
        .eq("organization_id", ORGANIZATION)
        .is("deleted_at", null)
        .select("id");
      if (updateError || updated?.length !== group.length) {
        failed = "asset_mark_failed";
        break;
      }
      deleted += group.length;
    }
    if (failed || rows.length < 100) break;
  }
  const { count: remaining, error: countError } = await admin.from("storage_assets")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", ORGANIZATION)
    .in("camera_id", [...CAMERAS])
    .in("bucket", [...BUCKETS])
    .is("deleted_at", null);
  if (countError) failed = "count_failed";
  if (failed) {
    console.error("potengi_retirement_cleanup_failed", { reason: failed, deleted });
  }
  return NextResponse.json({
    ok: !failed, deleted, remaining: remaining ?? null,
    complete: !failed && remaining === 0,
  }, { status: failed ? 207 : 200, headers: { "Cache-Control": "no-store" } });
}

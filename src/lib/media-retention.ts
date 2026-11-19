import { createAdminClient } from "@/src/lib/supabase/admin";

const MAX_ORPHAN_BATCHES = 10;
const MAX_UNPAID_BATCHES = 5;
const ALLOWED_BUCKETS = new Set(["analysis-frames", "event-keyframes", "event-clips", "preserved-clips"]);

type OrphanCandidate = { bucket: string; storage_path: string };
type UnpaidCandidate = OrphanCandidate & { id: string; camera_id: string };

export async function cleanupOrphanMedia(admin: ReturnType<typeof createAdminClient>) {
  let deleted = 0;
  let batches = 0;
  let failure: string | null = null;
  for (let batch = 0; batch < MAX_ORPHAN_BATCHES; batch += 1) {
    // Service-role-only SQL rechecks age, missing owner/camera, no registered
    // asset and no clip request. Never DELETE storage.objects directly.
    const { data, error } = await admin.rpc("monitoria_legacy_orphan_media_candidates", {
      p_limit: 100,
    });
    if (error) { failure = error.message; break; }
    const rows = (data ?? []) as OrphanCandidate[];
    if (!rows.length) break;
    batches += 1;
    const groups = new Map<string, string[]>();
    for (const row of rows) {
      if (!["event-clips", "event-keyframes"].includes(row.bucket)) {
        failure = "unexpected_orphan_bucket"; break;
      }
      const paths = groups.get(row.bucket) ?? [];
      paths.push(row.storage_path);
      groups.set(row.bucket, paths);
    }
    if (failure) break;
    for (const [bucket, paths] of groups) {
      const { error: deleteError } = await admin.storage.from(bucket).remove(paths);
      if (deleteError) { failure = deleteError.message; break; }
      deleted += paths.length;
    }
    if (failure || rows.length < 100) break;
  }
  return { deleted, batches, failure };
}

export async function cleanupUnpaidMedia(admin: ReturnType<typeof createAdminClient>, now: string) {
  let deleted = 0;
  let batches = 0;
  let failure: string | null = null;
  for (let batch = 0; batch < MAX_UNPAID_BATCHES; batch += 1) {
    // Based on the camera's paid coverage end + 30 full days. Trials, recent
    // paid invoices and grace coverage are excluded in the SQL predicate.
    // Does not remove event/analysis/billing metadata.
    const { data, error } = await admin.rpc("monitoria_unpaid_media_candidates", {
      p_limit: 100,
    });
    if (error) { failure = error.message; break; }
    const rows = (data ?? []) as UnpaidCandidate[];
    if (!rows.length) break;
    batches += 1;
    const groups = new Map<string, UnpaidCandidate[]>();
    for (const row of rows) {
      if (!ALLOWED_BUCKETS.has(row.bucket)) {
        failure = "unexpected_unpaid_bucket"; break;
      }
      groups.set(row.bucket, [...(groups.get(row.bucket) ?? []), row]);
    }
    if (failure) break;
    const completed: string[] = [];
    for (const [bucket, group] of groups) {
      // Recheck eligibility immediately before irreversible deletion.
      const { data: fresh, error: freshError } = await admin.rpc(
        "monitoria_unpaid_media_candidates", { p_limit: 100 },
      );
      if (freshError) { failure = freshError.message; break; }
      const stillEligible = new Set(((fresh ?? []) as UnpaidCandidate[]).map((x) => x.id));
      const safeGroup = group.filter((x) => stillEligible.has(x.id));
      if (!safeGroup.length) continue;
      const { error: deleteError } = await admin.storage.from(bucket)
        .remove(safeGroup.map((x) => x.storage_path));
      if (deleteError) { failure = deleteError.message; break; }
      completed.push(...safeGroup.map((x) => x.id));
      deleted += safeGroup.length;
    }
    if (completed.length) {
      const { error: markError } = await admin.from("storage_assets")
        .update({ status: "deleted", deleted_at: now })
        .in("id", completed).is("deleted_at", null);
      if (markError) { failure = "unpaid_asset_mark_failed:" + markError.message; break; }
    }
    if (failure || rows.length < 100) break;
  }
  return { deleted, batches, failure };
}


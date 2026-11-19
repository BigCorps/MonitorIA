import { NextResponse, type NextRequest } from "next/server";
import { cleanupCurrentPdvTemporalFrames } from "@/src/pdv-legal/temporal-retention";
import {cleanupPdvSaleClips} from "@/src/pdv-legal/sale-clip-retention";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BATCH_SIZE = 100;
const MAX_STORAGE_BATCHES = 20;
const MAX_METADATA_BATCHES = 8;
const MAX_ORPHAN_BATCHES = 10;
const MAX_UNPAID_BATCHES = 5;
const ALLOWED_BUCKETS = new Set([
  "analysis-frames",
  "event-keyframes",
  "event-clips",
  "preserved-clips",
]);

type ExpiredAsset = { id: string; bucket: string; storage_path: string };

function authorized(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(
    secret && secret.length >= 16 &&
      request.headers.get("authorization") === `Bearer ${secret}`,
  );
}


type OrphanCandidate = { bucket: string; storage_path: string };
type UnpaidCandidate = OrphanCandidate & { id: string; camera_id: string };

async function cleanupOrphanMedia(admin: ReturnType<typeof createAdminClient>) {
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

async function cleanupUnpaidMedia(admin: ReturnType<typeof createAdminClient>, now: string) {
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

export async function GET(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const supabase = createAdminClient();
  const now = new Date().toISOString();
  let scanned = 0;
  let storageObjectsDeleted = 0;
  let storageRowsMarked = 0;
  let eventsDeleted = 0;
  let analysisJobsDeleted = 0;
  let assetRowsDeleted = 0;
  const failures: Array<{ bucket: string; message: string }> = [];
  let metadataPurgeError: string | null = null;

  for (let batch = 0; batch < MAX_STORAGE_BATCHES; batch += 1) {
    const { data: rows, error: listError } = await supabase
      .from("storage_assets")
      .select("id,bucket,storage_path")
      .not("expires_at", "is", null)
      .lte("expires_at", now)
      .is("deleted_at", null)
      .order("expires_at", { ascending: true })
      .limit(BATCH_SIZE);

    if (listError) {
      console.error("Falha ao listar ativos expirados:", listError.message);
      return NextResponse.json({ ok: false, error: "expired_assets_unavailable" }, { status: 500 });
    }

    const assets = (rows ?? []) as ExpiredAsset[];
    scanned += assets.length;
    if (!assets.length) break;

    const byBucket = new Map<string, ExpiredAsset[]>();
    for (const asset of assets) {
      if (!ALLOWED_BUCKETS.has(asset.bucket)) {
        failures.push({ bucket: asset.bucket, message: "bucket_not_allowed" });
        continue;
      }
      const group = byBucket.get(asset.bucket) ?? [];
      group.push(asset);
      byBucket.set(asset.bucket, group);
    }

    const deletedIds: string[] = [];
    for (const [bucket, group] of byBucket) {
      const { error: removeError } = await supabase.storage
        .from(bucket)
        .remove(group.map((asset) => asset.storage_path));
      if (removeError) {
        failures.push({ bucket, message: removeError.message });
        console.error(`Falha ao remover objetos de ${bucket}:`, removeError.message);
        continue;
      }
      storageObjectsDeleted += group.length;
      deletedIds.push(...group.map((asset) => asset.id));
    }

    if (deletedIds.length) {
      const { error: markError } = await supabase
        .from("storage_assets")
        .update({ status: "deleted", deleted_at: now })
        .in("id", deletedIds);
      if (markError) {
        console.error("Falha ao registrar exclusão de ativos:", markError.message);
        return NextResponse.json({
          ok: false,
          error: "asset_deletion_registration_failed",
          storageObjectsDeleted,
        }, { status: 500 });
      }
      storageRowsMarked += deletedIds.length;
    }

    if (assets.length < BATCH_SIZE) break;
  }

  for (let batch = 0; batch < MAX_METADATA_BATCHES; batch += 1) {
    const { data: purgeRows, error: purgeError } = await supabase.rpc(
      "purge_expired_monitoria_metadata",
      { p_limit: 500 },
    );
    if (purgeError) {
      metadataPurgeError = purgeError.message;
      console.error("Falha ao expurgar metadados:", purgeError.message);
      failures.push({ bucket: "metadata", message: purgeError.message });
      break; // Other cleanup phases must still run.
    }

    const purge = Array.isArray(purgeRows) ? purgeRows[0] : purgeRows;
    const currentEvents = Number(purge?.events_deleted ?? 0);
    const currentJobs = Number(purge?.jobs_deleted ?? 0);
    const currentAssets = Number(purge?.asset_rows_deleted ?? 0);
    eventsDeleted += currentEvents;
    analysisJobsDeleted += currentJobs;
    assetRowsDeleted += currentAssets;
    if (!currentEvents && !currentJobs && !currentAssets) break;
  }

  const { data: healthRows, error: healthError } = await supabase
    .from("camera_retention_usage")
    .select("events_with_keyframe_mismatch");
  const keyframeMismatches = healthError
    ? null
    : (healthRows ?? []).reduce(
        (total: number, row: any) => total + Number(row.events_with_keyframe_mismatch ?? 0),
        0,
      );
  if (healthError) console.error("Falha ao consultar saúde da retenção:", healthError.message);

  // Agent 1.0.4: 24-hour replay ledger. The existing once-daily
  // CRON_SECRET-protected job must keep up with dozens of cameras; the old
  // 4x500 ceiling (2,000/day) could leak thousands of rows every day.
  // Each service_role RPC is bounded and uses SKIP LOCKED. Most days require
  // just one call; long outages/backlogs stop at 80,000 per execution.
  const AGENT_NONCE_PURGE_BATCH = 1_000;
  const AGENT_NONCE_PURGE_MAX_BATCHES = 80;
  let agentProofNoncesDeleted = 0;
  let agentProofNonceBacklogPossible = false;
  for (let batch = 0; batch < AGENT_NONCE_PURGE_MAX_BATCHES; batch += 1) {
    const { data: removed, error: nonceError } = await supabase.rpc(
      "purge_expired_agent_installation_nonces",
      { p_limit: AGENT_NONCE_PURGE_BATCH },
    );
    if (nonceError) {
      console.error("Falha ao limpar nonces expirados do Agent 1.0.4:", nonceError.message);
      failures.push({ bucket: "agent_nonces", message: nonceError.message });
      break; // Other cleanup phases must still run.
    }
    const count = Number(removed);
    if (!Number.isSafeInteger(count) || count < 0 || count > AGENT_NONCE_PURGE_BATCH) {
      console.error("Falha ao limpar nonces do Agent 1.0.4: retorno inconsistente da função.");
      failures.push({ bucket: "agent_nonces", message: "invalid_result" });
      break;
    }
    agentProofNoncesDeleted += count;
    if (count < AGENT_NONCE_PURGE_BATCH) break;
    if (batch === AGENT_NONCE_PURGE_MAX_BATCHES - 1) {
      agentProofNonceBacklogPossible = true;
      console.warn("Retenção Agent 1.0.4 atingiu limite diário de limpeza de nonces; revisar backlog.");
    }
  }

  const pdvTemporalRetention=await cleanupCurrentPdvTemporalFrames(supabase);
  const pdvSaleClipRetention=await cleanupPdvSaleClips(supabase);
  if (pdvTemporalRetention.status === "unavailable") {
    failures.push({ bucket: "pdv-temporal-frames", message: "cleanup_unavailable" });
  }
  if (pdvSaleClipRetention.status === "unavailable") {
    failures.push({ bucket: "pdv-sale-clips", message: "cleanup_unavailable" });
  }
  const orphanCleanup = await cleanupOrphanMedia(supabase);
  const unpaidMediaCleanup = await cleanupUnpaidMedia(supabase, now);
  if (orphanCleanup.failure) failures.push({ bucket: "legacy_orphans", message: orphanCleanup.failure });
  if (unpaidMediaCleanup.failure) failures.push({ bucket: "unpaid_media", message: unpaidMediaCleanup.failure });
  return NextResponse.json({
    ok: failures.length === 0,
    partial: failures.length > 0,
    metadataPurgeError,
    orphanCleanup,
    unpaidMediaCleanup,
    pdvTemporalRetention,
    pdvSaleClipRetention,
    scanned,
    storageObjectsDeleted,
    storageRowsMarked,
    eventsDeleted,
    analysisJobsDeleted,
    assetRowsDeleted,
    agentProofNoncesDeleted,
    agentProofNonceBacklogPossible,
    keyframeMismatches,
    failedBuckets: failures,
    executedAt: now,
  }, {
    status: failures.length > 0 ? 207 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}

import { NextResponse, type NextRequest } from "next/server";
import { cleanupCurrentPdvTemporalFrames } from "@/src/pdv-legal/temporal-retention";
import {cleanupPdvSaleClips} from "@/src/pdv-legal/sale-clip-retention";
import { createAdminClient } from "@/src/lib/supabase/admin";
import {cleanupExpiredDirectGrants} from "@/src/lib/event-direct-upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const BATCH_SIZE = 100;
const MAX_STORAGE_BATCHES = 20;
const MAX_METADATA_BATCHES = 8;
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


export async function GET(request: NextRequest) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const supabase = createAdminClient();
  const now = new Date().toISOString();
  // Preserve historical evidence before either irreversible object sweep.
  // If the DB floor is unavailable, fail closed; the next normal cron retries.
  const {data:floorResult,error:floorError}=await supabase.rpc("monitoria_refresh_evidence_floors_v1");
  const floorUnavailable=!!floorError||floorResult?.backlog!==false;
  if(floorError){
    console.error("Falha ao preservar evidências históricas:",floorError.message);

  }
  let scanned = 0;
  let storageObjectsDeleted = 0;
  let storageRowsMarked = 0;
  let eventsDeleted = 0;
  let analysisJobsDeleted = 0;
  let assetRowsDeleted = 0;
  const failures: Array<{ bucket: string; message: string }> = [];
  let metadataPurgeError: string | null = null;

  if(floorUnavailable)failures.push({bucket:"historical-evidence",message:"floor_unavailable"});
  for (let batch = 0; !floorUnavailable && batch < MAX_STORAGE_BATCHES; batch += 1) {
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

  for (let batch = 0; !floorUnavailable && batch < MAX_METADATA_BATCHES; batch += 1) {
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

  // This cron needs a global scalar, not the camera dashboard projection.
  const { data: healthTotal, error: healthError } = await supabase
    .rpc("retention_keyframe_health_total_v1");
  const healthCount = typeof healthTotal === "number" || (typeof healthTotal === "string" && /^\d+$/.test(healthTotal))
    ? Number(healthTotal) : NaN;
  const keyframeMismatches = !healthError && Number.isSafeInteger(healthCount) && healthCount >= 0
    ? healthCount : null;
  if (keyframeMismatches === null) {
    console.error("Falha ao consultar saúde da retenção:", healthError?.message ?? "invalid_health_result");
  }

  // Agent 1.0.4: 24-hour replay ledger. The existing three-hour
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
      console.warn("Retenção Agent 1.0.4 atingiu o limite de limpeza de nonces desta execução.");
    }
  }

  const pdvTemporalRetention=await cleanupCurrentPdvTemporalFrames(supabase);
  const pdvSaleClipRetention=floorUnavailable?{status:"unavailable",objects:0,rows:0}:await cleanupPdvSaleClips(supabase);
  if (pdvTemporalRetention.status === "unavailable") {
    failures.push({ bucket: "pdv-temporal-frames", message: "cleanup_unavailable" });
  }
  if (pdvSaleClipRetention.status === "unavailable") {
    failures.push({ bucket: "pdv-sale-clips", message: "cleanup_unavailable" });
  }
  const { data: vipMosaicEvidenceRetention, error: mosaicRetentionError } = await supabase.rpc("purge_vip_mosaic_submission_drafts");
  if (mosaicRetentionError &&
      (process.env.MONITORIA_VIP_MOSAIC_EVIDENCE_ENABLED === "true" || !["PGRST202", "42883"].includes(mosaicRetentionError.code))) {
    failures.push({ bucket: "vip-mosaic-results", message: "cleanup_unavailable" });
  }
  // Existing protected retention schedule, no additional cron. This only
  // removes expired pilot staging grants, never canonical ready evidence.
  const directUploadRetention=await cleanupExpiredDirectGrants(supabase).catch(()=>({status:"unavailable",deleted:0}));
  if(directUploadRetention.status==="unavailable" || (directUploadRetention.status==="not_installed" && process.env.MONITORIA_EVENT_DIRECT_PILOT_ENABLED==="1")) {
    failures.push({bucket:"event-keyframe-staging",message:"cleanup_unavailable"});
  }
  return NextResponse.json({
    directUploadRetention,
    vipMosaicEvidenceRetention: vipMosaicEvidenceRetention ?? undefined,
    ok: failures.length === 0,
    partial: failures.length > 0,
    metadataPurgeError,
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



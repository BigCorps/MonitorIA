import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { signedEvidenceLifetimeSeconds } from "@/src/lib/storage-asset-retention";
import { VIP_LING_MODEL } from "@/src/ai/model-policy";
import { historicalAssetPath, historicalEngine, type HistoryCase } from "./contract";
import { historyPilotOrganization } from "./scope";

const MAX_IMAGE = 650_000;
const MAX_FRAMES = 4;
const MAX_EVENT_BYTES = 4_000_000;
export const HISTORY_CLIP_CHUNK_BYTES = 480_000;
const MAX_CLIP_BYTES = 18_000_000;
const IMAGE_BUCKETS = new Set(["event-keyframes", "analysis-frames"]);

// Amostra inicial do inventário da ConviteIA, selecionada por modelo e categoria.
const INITIAL_SAMPLE = [
  "48fdd856-a421-4dea-acb9-b675ff1830e9", // Luna, entrada
  "159d5591-3127-431b-abe4-93122051c545", // Ling, saída
  "0b736202-c7b3-4ffc-aa58-815e5c7fbbff", // Luna, presença
  "750ea622-0ee1-4500-af60-714ea6f93eb5", // Ling, movimentação de objeto
  "0c376198-896e-45fd-8344-9038e877d931", // Luna, mudança na cena
  "5d796044-1b7f-473c-872c-2dfe9388159c", // Ling, aparecimento de objeto
  "b68065e4-99c4-4474-8c7c-12ed9e13c6db", // Luna, saída de veículo
  "512ab343-a82d-4f82-8bf3-80bba26c0220", // Ling, entrada de veículo
];

export async function historicalIndex(organizationId: string) {
  const db = createAdminClient();
  const now = new Date().toISOString();
  const query = (provider: string, model: string) => db.from("events")
    .select("id,started_at,primary_event_type,headline,analysis_jobs!events_analysis_job_id_fkey!inner(provider,model)")
    .eq("organization_id", organizationId).eq("analysis_jobs.provider", provider).eq("analysis_jobs.model", model)
    .is("deleted_at", null).gt("expires_at", now);
  const engines = [["openai", "gpt-6-luna"], ["deepinfra", VIP_LING_MODEL]];
  const reads = await Promise.all(engines.map(async ([provider, model]) => {
    const latest = query(provider, model).order("started_at", { ascending: false }).limit(24);
    if (organizationId !== historyPilotOrganization) return [await latest];
    return Promise.all([query(provider, model).in("id", INITIAL_SAMPLE), latest]);
  }));
  if (reads.flat().some((result) => result.error)) throw new Error("historical_index");
  const unique = new Map(reads.flatMap((results, index) => results.flatMap((result) =>
    (result.data ?? []).map((row) => [String(row.id), {
      eventId: String(row.id), startedAt: String(row.started_at), kind: String(row.primary_event_type),
      headline: typeof row.headline === "string" ? row.headline : null, engine: index === 0 ? "Luna" : "Ling",
      recommended: organizationId === historyPilotOrganization && INITIAL_SAMPLE.includes(String(row.id)),
    }] as const))));
  return Array.from(unique.values()).sort((a, b) => Number(b.recommended) - Number(a.recommended));
}

export async function historicalCase(organizationId: string, eventId: string, includeFrames = true): Promise<HistoryCase | null> {
  const packet = await readHistoricalEvidence(organizationId, eventId, includeFrames ? "all" : "0");
  return packet?.item ?? null;
}

export async function readHistoricalEvidence(organizationId: string, eventId: string, part: string) {
  const db = createAdminClient();
  const now = new Date().toISOString();
  const eventResponse = await db.from("events")
    .select("id,camera_id,analysis_job_id,started_at,ended_at,primary_event_type,analyzed_payload,expires_at")
    .eq("organization_id", organizationId).eq("id", eventId).is("deleted_at", null).gt("expires_at", now).maybeSingle();
  if (eventResponse.error) throw new Error("historical_event_query");
  const event = eventResponse.data;
  if (!event?.analysis_job_id || !event.camera_id || !event.analyzed_payload || !event.ended_at) return null;

  const [jobResult, assetsResult, costsResult] = await Promise.all([
    db.from("analysis_jobs").select("provider,model,latency_ms").eq("organization_id", organizationId)
      .eq("camera_id", event.camera_id).eq("id", event.analysis_job_id).maybeSingle(),
    db.from("storage_assets").select("id,kind,bucket,storage_path,mime_type,byte_size,captured_at,content_sha256,expires_at")
      .eq("organization_id", organizationId).eq("event_id", eventId).eq("camera_id", event.camera_id)
      .eq("status", "ready").is("deleted_at", null).gt("expires_at", now)
      .order("captured_at", { ascending: true }).limit(24),
    db.from("usage_events").select("estimated_cost_usd").eq("organization_id", organizationId)
      .eq("analysis_job_id", event.analysis_job_id).limit(50),
  ]);
  if (jobResult.error || assetsResult.error) throw new Error("historical_dependencies");
  const job = jobResult.data;
  const engine = job && historicalEngine(job.provider, job.model);
  if (!engine) return null;

  const safeAssets = (assetsResult.data ?? []).filter((entry) => historicalAssetPath(entry.storage_path, organizationId, event.camera_id));
  const candidateFrames = safeAssets.filter((entry) => IMAGE_BUCKETS.has(entry.bucket) && entry.captured_at &&
    ["image/jpeg", "image/png"].includes(entry.mime_type) && entry.byte_size > 0 && entry.byte_size <= MAX_IMAGE);
  const spaced = candidateFrames.length <= MAX_FRAMES ? candidateFrames :
    Array.from({ length: MAX_FRAMES }, (_, index) => candidateFrames[Math.round(index * (candidateFrames.length - 1) / (MAX_FRAMES - 1))]);
  const clip = safeAssets.find((entry) => entry.kind === "preserved_clip" && entry.mime_type === "video/mp4" && ["event-clips", "preserved-clips"].includes(entry.bucket));
  const frames: HistoryCase["frames"] = [];
  let missingAssets = candidateFrames.length === 0 && !clip ? 1 : 0;
  let size = 0;
  let readErrors = 0;
  let integrityErrors = 0;
  const selectedFrames = part === "all" ? spaced : part === "0" ? [] : spaced.slice(Number(part) - 1, Number(part));
  for (const asset of selectedFrames) {
    const { data, error } = await db.storage.from(asset.bucket).download(asset.storage_path);
    if (error || !data) {
      readErrors++;
      missingAssets++;
      continue;
    }
    if (data.size > MAX_IMAGE || size + data.size > MAX_EVENT_BYTES || data.size !== asset.byte_size) {
      integrityErrors++;
      missingAssets++;
      continue;
    }
    const buffer = Buffer.from(await data.arrayBuffer());
    if (asset.content_sha256 && createHash("sha256").update(buffer).digest("hex") !== asset.content_sha256) {
      integrityErrors++;
      missingAssets++;
      continue;
    }
    frames.push({ assetId: asset.id, capturedAt: asset.captured_at, mimeType: asset.mime_type, base64: buffer.toString("base64") });
    size += buffer.length;
  }
  const costs = costsResult.data ?? [];
  const amounts = costs.map((row) => row.estimated_cost_usd === null ? NaN : Number(row.estimated_cost_usd));
  const item: HistoryCase = {
    eventId, cameraId: event.camera_id, startedAt: event.started_at, endedAt: event.ended_at, kind: event.primary_event_type,
    reference: { engine, provider: job.provider, model: job.model, latencyMs: job.latency_ms,
      estimatedCostUsd: amounts.length && amounts.every(Number.isFinite) ? amounts.reduce((sum, amount) => sum + amount, 0) : null,
      analysis: event.analyzed_payload },
    frames, clip: clip ? { assetId: clip.id, capturedAt: clip.captured_at, sha256: clip.content_sha256 } : null, missingAssets,
  };
  const clipSource = clip && clip.captured_at && /^[a-f0-9]{64}$/.test(clip.content_sha256 ?? "") &&
    Number.isSafeInteger(clip.byte_size) && clip.byte_size > 0 && clip.byte_size <= MAX_CLIP_BYTES ? clip : null;
  return { item, expectedFrames: spaced.length, readErrors, integrityErrors, clipSource,
    stationFrames: spaced, eventExpiresAt: event.expires_at };
}

export async function signHistoryStationAssets(evidence: NonNullable<Awaited<ReturnType<typeof readHistoricalEvidence>>>,
  grantExpiresAt: number) {
  const { clipSource, item, eventExpiresAt, stationFrames } = evidence;
  if (!clipSource || !stationFrames.length) return null;
  const db = createAdminClient();
  const remainingGrant = grantExpiresAt - Math.ceil(Date.now() / 1000);
  const sign = async (asset: typeof clipSource) => {
    const ttl = signedEvidenceLifetimeSeconds(asset.expires_at, eventExpiresAt);
    if (!ttl || remainingGrant <= 0 || !asset.content_sha256 || !/^[a-f0-9]{64}$/.test(asset.content_sha256)) return null;
    const { data, error } = await db.storage.from(asset.bucket).createSignedUrl(asset.storage_path, Math.min(ttl, remainingGrant, 180));
    if (error || !data?.signedUrl) return null;
    const url = new URL(data.signedUrl);
    if (url.origin !== new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").origin ||
        url.pathname !== `/storage/v1/object/sign/${asset.bucket}/${asset.storage_path}`) return null;
    return { assetId: asset.id, url: data.signedUrl, byteSize: asset.byte_size, sha256: asset.content_sha256,
      capturedAt: asset.captured_at, mimeType: asset.mime_type };
  };
  const [clip, ...frames] = await Promise.all([sign(clipSource), ...stationFrames.map(sign)]);
  if (!clip || frames.some((asset) => !asset)) return null;
  // Conclusions and prose from the historical interpretation stay out of the machine handoff.
  return { item: { ...item, reference: { ...item.reference, analysis: { primaryEventType: item.kind } } }, clip, frames };
}

export async function readHistoryClipChunk(clip: {
  id: string; bucket: string; storage_path: string; byte_size: number; content_sha256: string;
}, index: number) {
  const from = index * HISTORY_CLIP_CHUNK_BYTES;
  if (!Number.isSafeInteger(index) || index < 0 || from >= clip.byte_size) return null;
  const through = Math.min(clip.byte_size, from + HISTORY_CLIP_CHUNK_BYTES) - 1;
  const count = through - from + 1;
  const db = createAdminClient();
  const { data, error } = await db.storage.from(clip.bucket).createSignedUrl(clip.storage_path, 30);
  if (error || !data) throw new Error("historical_clip_sign");
  const url = new URL(data.signedUrl);
  if (url.origin !== new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").origin ||
      url.pathname !== `/storage/v1/object/sign/${clip.bucket}/${clip.storage_path}`) throw new Error("historical_clip_origin");
  const result = await fetch(url, {
    headers: { Range: `bytes=${from}-${through}` }, redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(18_000),
  });
  const ranged = result.status === 206 && result.headers.get("content-range") === `bytes ${from}-${through}/${clip.byte_size}`;
  const full = result.status === 200 && clip.byte_size <= 3_000_000 &&
    Number(result.headers.get("content-length")) === clip.byte_size;
  if ((!ranged && !full) || !result.body) {
    await result.body?.cancel();
    throw new Error("historical_clip_range");
  }

  // Read only as far as the requested slice, including when the server omits Range support.
  const reader = result.body.getReader();
  const bytes = Buffer.allocUnsafe(count);
  const offset = ranged ? 0 : from;
  let position = 0;
  let copied = 0;
  try {
    while (copied < count) {
      const { done, value } = await reader.read();
      if (done) break;
      const start = Math.max(0, offset - position);
      const end = Math.min(value.length, offset + count - position);
      if (start < end) {
        bytes.set(value.subarray(start, end), copied);
        copied += end - start;
      }
      position += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (copied !== count) throw new Error("historical_clip_length");
  return { assetId: clip.id, index, from, byteSize: clip.byte_size, sha256: clip.content_sha256,
    base64: bytes.toString("base64") };
}

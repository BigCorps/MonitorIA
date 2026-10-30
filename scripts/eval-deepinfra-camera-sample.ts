/** One-shot server-side evaluation. No timeline, analysis-job or notification writes. */
import { createHash } from "node:crypto";
import OpenAI from "openai";
import { createAdminClient } from "../src/lib/supabase/admin";
import { CameraProfileSchema } from "../src/contracts/camera-profile";
import { sanitizePostgresJson } from "../src/lib/postgres-safe-json";
import { EVALUATION_MODELS, evaluateDeepInfra } from "../src/vision/deepinfra-evaluation";
import { LIGHTNING_MODEL, newImageChallenge, probeLightning } from "../src/vision/deepinfra-image-probe";
import type { AnalyzeEventInput } from "../src/vision/types";

const NVIDIA_RUN = "nvidia-image-check-20261026";
const NVIDIA = process.env.MONITORIA_DEEPINFRA_EVAL_RUN === NVIDIA_RUN;
const RUN = NVIDIA ? NVIDIA_RUN : "camera-cost006-20261026";
const ORG = "acb1f441-24f7-4abb-93ba-54eaa062fb74";
const CAMERAS = new Set(["721c4dfc-4ffa-4808-b053-b97e1a1bfe08", "670a9cab-39d9-490f-8a3f-8c4c6906f78e"]);
const SAMPLES = ["3b85ea9d-c5c8-44b8-a5b8-1a17de1e96f2", "4560d0b4-55ee-4318-8cff-e18bfd646620", "28c655d7-4198-4171-a086-828a8dcf28cb", "4389311a-aa7a-464b-9fb2-74afa3bcf638"];

async function run() {
  if (process.env.MONITORIA_DEEPINFRA_EVAL_RUN !== RUN || process.env.VERCEL_ENV !== "production") return;
  if (!process.env.DEEPINFRA_API_KEY) throw new Error("evaluation_key_missing");
  const db = createAdminClient();
  // Atomic create in the existing private bucket prevents duplicate paid evaluation on rebuilds.
  const claimPath = `${ORG}/evaluations/${RUN}/claim.png`;
  const { error: claimError } = await db.storage.from("event-keyframes").upload(claimPath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"), { contentType: "image/png", upsert: false });
  if (claimError) {
    const status = String((claimError as any).statusCode ?? "");
    if (status === "409" || /already exists|duplicate/i.test(claimError.message)) { console.log("[deepinfra-eval] already claimed; no paid calls"); return; }
    throw new Error("evaluation_claim_failed");
  }
  const client = new OpenAI({ apiKey: process.env.DEEPINFRA_API_KEY, baseURL: "https://api.deepinfra.com/v1/openai", timeout: 120_000, maxRetries: 0 });
  if (NVIDIA) {
    let passed = true;
    let previousChallenge = "";
    for (let n = 0; n < 2; n++) {
      let challenge = newImageChallenge();
      while (JSON.stringify(challenge) === previousChallenge) challenge = newImageChallenge();
      previousChallenge = JSON.stringify(challenge);
      const probe = await probeLightning(client, challenge);
      const { error: saveError } = await db.from("usage_events").insert(sanitizePostgresJson({ organization_id: ORG, provider: "deepinfra", model: LIGHTNING_MODEL.id,
        input_tokens: probe.inputTokens, output_tokens: probe.outputTokens, cached_input_tokens: probe.cachedInputTokens, estimated_cost_usd: probe.estimatedCostUsd,
        pricing: { inputUsdPer1M: 0.06, cachedInputUsdPer1M: 0.03, outputUsdPer1M: 0.16 },
        metadata: { purpose: "isolated_image_input_probe", run: RUN, probeIndex: n, evaluation: probe, costUnknown: probe.costUnknown, isMonitoringEvent: false } }));
      if (saveError) throw new Error("evaluation_probe_save_failed");
      console.log(JSON.stringify({ evaluation: RUN, probe: n, passed: probe.passed, status: probe.status }));
      passed = passed && probe.passed;
      if (probe.status === "request_error") break;
    }
    if (!passed) { console.log("[deepinfra-eval] image capability not demonstrated; no camera calls"); return; }
  }
  for (const ingestionId of SAMPLES) {
    const { data: row, error } = await db.from("event_ingestions").select("id,camera_id,agent_event_id,started_at,ended_at,local_metrics,analysis_context,analysis_job_id,expected_frame_count")
      .eq("organization_id", ORG).eq("id", ingestionId).eq("status", "completed").single();
    if (error || !row || !CAMERAS.has(row.camera_id)) throw new Error("evaluation_sample_unavailable");
    const profile = CameraProfileSchema.parse(row.analysis_context.cameraProfile);
    if (profile.cameraId !== row.camera_id) throw new Error("evaluation_profile_mismatch");
    const { data: frameRows, error: frameError } = await db.from("event_ingestion_frames").select("frame_label,captured_at,storage_path,content_sha256,byte_size").eq("ingestion_id", ingestionId).order("captured_at");
    if (frameError || !frameRows || frameRows.length !== row.expected_frame_count || frameRows.length < 1 || frameRows.length > 4) throw new Error("evaluation_frames_invalid");
    const frames: AnalyzeEventInput["frames"] = [];
    for (const f of frameRows) {
      if (Number(f.byte_size) > 2_000_000) throw new Error("evaluation_frame_too_large");
      const { data: blob, error: downloadError } = await db.storage.from("event-keyframes").download(f.storage_path);
      if (downloadError || !blob || blob.size > 2_000_000) throw new Error("evaluation_frame_unavailable");
      const bytes = Buffer.from(await blob.arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== f.content_sha256) throw new Error("evaluation_frame_integrity");
      frames.push({ label: f.frame_label, capturedAt: f.captured_at, imageUrl: `data:image/jpeg;base64,${bytes.toString("base64")}` });
    }
    const { data: baseline } = await db.from("events").select("id,analyzed_payload").eq("organization_id", ORG).eq("analysis_job_id", row.analysis_job_id).is("deleted_at", null).limit(1).maybeSingle();
    const { data: previous } = await db.from("events").select("started_at,ended_at,headline,primary_event_type,summary").eq("organization_id", ORG).eq("camera_id", row.camera_id).is("deleted_at", null).lt("started_at", row.started_at).order("started_at", { ascending: false }).limit(5);
    const input: AnalyzeEventInput = { organizationId: ORG, eventId: row.agent_event_id, startedAt: row.started_at, endedAt: row.ended_at, profile, frames, localMetrics: row.local_metrics, planCode: "intensive", analysisMode: "balanced",
      recentOperationalContext: (previous ?? []).reverse().map(e => ({ startedAt: e.started_at, endedAt: e.ended_at, headline: e.headline ?? "", primaryEventType: e.primary_event_type, summary: String(e.summary ?? "").slice(0, 320) })) };
    // Sequential paid calls; exactly eight maximum, no fallback or retry.
    for (const model of (NVIDIA ? [LIGHTNING_MODEL] : EVALUATION_MODELS)) {
      const result = await evaluateDeepInfra(client, model, input);
      const { error: saveError } = await db.from("usage_events").insert(sanitizePostgresJson({ organization_id: ORG, camera_id: row.camera_id, provider: "deepinfra", model: model.id,
        input_tokens: result.inputTokens, output_tokens: result.outputTokens, cached_input_tokens: result.cachedInputTokens,
        reasoning_tokens: result.reasoningTokens, estimated_cost_usd: result.estimatedCostUsd,
        pricing: { inputUsdPer1M: model.input, cachedInputUsdPer1M: model.cached, outputUsdPer1M: model.output },
        metadata: { purpose: "isolated_vision_evaluation", run: RUN, ingestionId, baselineEventId: baseline?.id ?? null,
          baseline: baseline?.analyzed_payload ?? null, evaluation: result, costUnknown: result.costUnknown, contract: "1.5", frameCount: frames.length, mode: "balanced", tier: "standard", isMonitoringEvent: false }
      }));
      if (saveError) throw new Error("evaluation_ledger_write_failed");
      console.log(JSON.stringify({ evaluation: RUN, model: model.id, sample: ingestionId, status: result.status, tokens: result.outputTokens, usd: result.estimatedCostUsd, costUnknown: result.costUnknown }));
    }
  }
  console.log("[deepinfra-eval] finite run complete; monitoring unchanged");
}
// Evaluation failure must never block the normal production application build.
run().catch(() => { console.error("[deepinfra-eval] stopped safely; inspect private ledger; no automatic retry"); });

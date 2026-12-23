import { measured, markIdle } from "@/src/lib/origin-meter-5a";
import { after, NextResponse, type NextRequest } from "next/server";
import { allowsIdleHint, ordinaryPublication, prepareOrdinaryCheckpoint, resolveStationScope } from "@/src/lib/ordinary-event-bridge";
import { processMonitoriaEventCore } from "@/src/lib/event-processor-v2";
import { sanitizePostgresJson } from "@/src/lib/postgres-safe-json";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const defer = z.object({ action: z.literal("defer"), ingestionId: z.string().uuid(), lease: z.string().uuid() }).strict();

export async function POST(request: NextRequest) {
  return measured(1,request,()=>handleMeasured(request));
}

async function handleMeasured(request: NextRequest) {
  if (process.env.MONITORIA_ORDINARY_EVENTS_ENABLED !== "1") return reply({ code: "disabled" }, 404);
  const scope = await resolveStationScope(request.headers.get("authorization"));
  if (!scope) return reply({ code: "unauthorized" }, 401);
  if (!request.body || !request.headers.get("content-type")?.startsWith("application/json")) {
    return reply({ code: "content_type" }, 415);
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let body: unknown;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 256 * 1024) {
        await reader.cancel();
        return reply({ code: "body_limit" }, 413);
      }
      chunks.push(value);
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return reply({ code: "invalid_json" }, 400);
  } finally {
    reader.releaseLock();
  }

  const db = createAdminClient();
  const filter = { p_org: scope.organizationId, p_agent: scope.agentId, p_camera: scope.cameraId };
  if (body && typeof body === "object" && Object.keys(body).length === 1 && "action" in body && body.action === "claim") {
    const { data, error } = await db.rpc("claim_ordinary_event", filter);
    if (error) return reply({ code: "bridge_unavailable" }, 503);
    if (!data) return reply({ code: "scope_revoked" }, 403);
    if (!data.ingestionId) {
      markIdle(request);
      if (Object.keys(data).length === 0 && request.nextUrl?.searchParams.get("idleHint") === "1" &&
          allowsIdleHint(request.headers.get("authorization"), scope)) {
        return reply({ empty: true, idleHint: true });
      }
      return reply({ empty: true });
    }
    const frames = await db.from("event_ingestion_frames").select("timeline")
      .eq("ingestion_id", data.ingestionId).order("captured_at");
    if (frames.error) return reply({ code: "bridge_unavailable" }, 503);
    const timelineAnchors = (frames.data ?? []).flatMap(({ timeline }) =>
      timeline?.source === "rtsp_timeline" && typeof timeline.segmentId === "string" &&
      /^\d{13}-\d{6}\.ts$/.test(timeline.segmentId) && typeof timeline.sourceTimestamp === "string"
        ? [{ segmentId: timeline.segmentId, sourceTimestamp: timeline.sourceTimestamp }]
        : []);
    return reply({ ...data, ...scope, installationId: scope.agentId,
      requestId: `agent-${data.ingestionId}`, evidenceMode: "agent_timeline", timelineAnchors });
  }

  const retry = defer.safeParse(body);
  if (retry.success) {
    const { data, error } = await db.rpc("defer_ordinary_event", {
      ...filter, p_ingestion: retry.data.ingestionId, p_lease: retry.data.lease,
    });
    if (error) return reply({ code: "bridge_unavailable" }, 503);
    return data ? reply({ deferred: true }) : reply({ code: "stale_lease" }, 409);
  }
  const parsed = ordinaryPublication.safeParse(body);
  if (!parsed.success) return reply({ code: "invalid_publication" }, 400);
  const input = parsed.data;
  const { data: receipt, error } = await db.from("event_ingestions")
    .select("analysis_context, started_at, ended_at")
    .eq("id", input.ingestionId).eq("organization_id", scope.organizationId)
    .eq("source_agent_id", scope.agentId).eq("camera_id", scope.cameraId)
    .eq("agent_event_id", input.eventId).eq("ordinary_lease", input.lease).maybeSingle();
  if (error) return reply({ code: "bridge_unavailable" }, 503);
  if (!receipt) return reply({ code: "publication_rejected" }, 409);
  const duration = Date.parse(receipt.ended_at) - Date.parse(receipt.started_at);
  if (duration < 0 || Math.abs(input.metrics.durationMs - duration) > 1 || input.metrics.coverage.sampledMs > duration + 1 ||
      input.anchors.some(item => Date.parse(item.capturedAt) < Date.parse(receipt.started_at) ||
        Date.parse(item.capturedAt) > Date.parse(receipt.ended_at)) ||
      input.canonical?.observations.some(item => item.offsetSeconds * 1000 > duration + 10)) {
    return reply({ code: "publication_outside_receipt" }, 409);
  }
  let prepared;
  try {
    prepared = prepareOrdinaryCheckpoint(input, receipt.analysis_context,{organizationId:scope.organizationId,cameraId:scope.cameraId,startedAt:receipt.started_at});
  } catch {
    return reply({ code: "profile_changed" }, 409);
  }
  const { lease, ingestionId, ...result } = input;
  const { data, error: saveError } = await db.rpc("save_ordinary_event", {
    ...filter, p_ingestion: ingestionId, p_lease: lease,
    p_result: sanitizePostgresJson(result), p_event: sanitizePostgresJson(prepared.event),
    p_checkpoint: sanitizePostgresJson(prepared.checkpoint),
  });
  if (saveError) return reply({ code: "bridge_unavailable" }, 503);
  if (!data) return reply({ code: "publication_rejected" }, 409);
  if (data.finalize) after(async () => {
    try { await processMonitoriaEventCore(ingestionId, "after"); }
    catch { console.error("ordinary_event_finalization_pending"); }
  });
  return reply({ accepted: true, duplicate: data.duplicate });
}


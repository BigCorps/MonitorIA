import { agentAuthFailure } from "@/src/lib/agent-auth-availability";
import { measured, markIdle } from "@/src/lib/origin-meter-5a";
import { NextResponse, type NextRequest } from "next/server";
import { authenticateAgent } from "@/src/lib/agent-auth";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function retryDelayMs(attemptCount: unknown) {
  const attempt = Math.max(1, Number(attemptCount ?? 1));
  return Math.min(60 * 60_000, 60_000 * 2 ** Math.min(6, attempt - 1));
}

export async function GET(request: NextRequest) {
  return measured(0,request,()=>handleMeasured(request));
}

function emptyQueue(request: NextRequest) {
  markIdle(request);
  return NextResponse.json({ ok: true, request: null }, { headers: { "Cache-Control": "no-store" } });
}

async function handleMeasured(request: NextRequest) {
  const agent = await authenticateAgent(request).catch(agentAuthFailure);
  if (agent instanceof Response) return agent;
  if (!agent) {
    return NextResponse.json({ ok: false, error: "invalid_agent_token" }, { status: 401 });
  }
  if (!agent.androidMode && agent.clipClaimIdle === true) return emptyQueue(request);

  const supabase = createAdminClient();
  const legacyClaim = () => supabase.rpc("claim_monitoria_clip_request", {
    p_agent_id: agent.id,
    p_organization_id: agent.organizationId,
    p_lease_seconds: 900,
  });
  let result = agent.androidMode ? await supabase.rpc("claim_android_monitoria_clip_request", {
    p_agent_id: agent.id,
    p_organization_id: agent.organizationId,
    p_site_id: agent.siteId,
    p_camera_ids: agent.androidAuthorization?.cameraIds ?? null,
  }) : await legacyClaim();
  // A rolling API/DB update preserves the already deployed private Agents.
  if (agent.androidMode === "pdv" && result.error?.code === "PGRST202") result = await legacyClaim();
  const { data, error } = result;

  if (error) {
    console.error("Falha ao reservar clipe:", error.message);
    return NextResponse.json({ ok: false, error: "clip_claim_failed" }, { status: 500 });
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.request_id) return emptyQueue(request);

  const storagePath = String(row.storage_path);
  if (agent.androidAuthorization && !agent.androidAuthorization.cameraIds.includes(String(row.camera_id))) {
    await supabase.from("clip_generation_requests").update({
      status: "pending",
      claim_token: null,
      claim_expires_at: null,
      attempt_count: Math.max(0, Number(row.attempt_count) - 1),
      next_attempt_at: new Date(Date.now() + 60 * 60_000).toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("id", row.request_id).eq("claim_token", row.claim_token);
    return emptyQueue(request);
  }
  const { data: signed, error: signedError } = await supabase.storage
    .from("event-clips")
    .createSignedUploadUrl(storagePath, { upsert: true });

  if (signedError || !signed?.signedUrl) {
    await supabase.from("clip_generation_requests").update({
      status: "pending",
      claim_token: null,
      claim_expires_at: null,
      error_code: "signed_upload_unavailable",
      error_message: signedError?.message ?? "URL de upload indisponível.",
      next_attempt_at: new Date(Date.now() + retryDelayMs(row.attempt_count)).toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("id", row.request_id).eq("claim_token", row.claim_token);

    return NextResponse.json({ ok: false, error: "signed_upload_unavailable" }, { status: 503 });
  }

  const uploadExpiresAt = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
  await supabase.from("clip_generation_requests").update({
    upload_expires_at: uploadExpiresAt,
    updated_at: new Date().toISOString(),
  }).eq("id", row.request_id).eq("claim_token", row.claim_token);

  return NextResponse.json({
    ok: true,
    request: {
      requestId: String(row.request_id),
      assetId: String(row.asset_id),
      eventId: String(row.event_id),
      cameraId: String(row.camera_id),
      agentEventId: row.agent_event_id ? String(row.agent_event_id) : null,
      storagePath,
      clipStartsAt: String(row.clip_starts_at),
      clipEndsAt: String(row.clip_ends_at),
      durationSeconds: Number(row.duration_seconds),
      attemptCount: Number(row.attempt_count ?? 1),
      claimToken: String(row.claim_token),
      signedUrl: String(signed.signedUrl),
      uploadExpiresAt,
    },
  }, { headers: { "Cache-Control": "no-store" } });
}

import { agentAuthFailure } from "@/src/lib/agent-auth-availability";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateAgent } from "@/src/lib/agent-auth";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ requestId: z.string().uuid() }).strict();

function closed() {
  return NextResponse.json(
    { ok: false, error: "targeted_claim_unavailable" },
    { status: 404, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * One-time canary only; NOT a replacement for the normal FIFO endpoint.
 * Explicitly allowlist both the Agent ID and the single request ID.
 * Without all three environment settings the endpoint is completely inert.
 */
export async function POST(request: NextRequest) {
  const enabled = process.env.MONITORIA_ONE_CLIP_CANARY_ENABLED === "true";
  const allowAgentId = process.env.MONITORIA_ONE_CLIP_CANARY_AGENT_ID?.trim() ?? "";
  const allowRequestId = process.env.MONITORIA_ONE_CLIP_CANARY_REQUEST_ID?.trim() ?? "";
  if (!enabled || !z.string().uuid().safeParse(allowAgentId).success ||
      !z.string().uuid().safeParse(allowRequestId).success) {
    return closed();
  }

  const agent = await authenticateAgent(request).catch(agentAuthFailure);
  if (agent instanceof Response) return agent;
  if (!agent) {
    return NextResponse.json(
      { ok: false, error: "invalid_agent_token" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (String(agent.id).toLowerCase() !== allowAgentId.toLowerCase()) {
    return closed();
  }

  let data: unknown;
  try {
    data = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success || parsed.data.requestId.toLowerCase() !== allowRequestId.toLowerCase()) {
    return closed();
  }

  const supabase = createAdminClient();
  const claimToken = randomUUID();
  const leaseExpiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
  const { data: row, error: claimError } = await supabase
    .from("clip_generation_requests")
    .update({
      status: "uploading",
      claim_token: claimToken,
      claimed_at: new Date().toISOString(),
      claim_expires_at: leaseExpiresAt,
      upload_expires_at: null,
      attempt_count: 1,
      error_code: null,
      error_message: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", parsed.data.requestId)
    .eq("agent_id", agent.id)
    .eq("organization_id", agent.organizationId)
    .eq("status", "pending")
    .eq("attempt_count", 0)
    .is("claim_token", null)
    .is("claim_expires_at", null)
    .is("next_attempt_at", null)
    .select("id,storage_asset_id,event_id,camera_id,agent_event_id,storage_path,clip_starts_at,clip_ends_at,duration_seconds,attempt_count")
    .maybeSingle();

  if (claimError) {
    console.error("Targeted one-clip claim failed:", claimError.code ?? "db_error");
    return NextResponse.json(
      { ok: false, error: "clip_claim_failed" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!row?.id) {
    // No fallback to the oldest pending request, ever.
    return NextResponse.json(
      { ok: true, request: null },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const storagePath = String(row.storage_path);
  const { data: signed, error: signedError } = await supabase.storage
    .from("event-clips")
    .createSignedUploadUrl(storagePath, { upsert: true });

  if (signedError || !signed?.signedUrl) {
    await supabase.from("clip_generation_requests").update({
      status: "pending",
      claim_token: null,
      claim_expires_at: null,
      error_code: "signed_upload_unavailable",
      error_message: "URL de upload indisponível.",
      next_attempt_at: new Date(Date.now() + 60_000).toISOString(),
      updated_at: new Date().toISOString(),
    })
      .eq("id", row.id)
      .eq("agent_id", agent.id)
      .eq("organization_id", agent.organizationId)
      .eq("status", "uploading")
      .eq("claim_token", claimToken);
    return NextResponse.json(
      { ok: false, error: "signed_upload_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  await supabase.from("clip_generation_requests").update({
    upload_expires_at: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
    updated_at: new Date().toISOString(),
  })
    .eq("id", row.id)
    .eq("agent_id", agent.id)
    .eq("organization_id", agent.organizationId)
    .eq("status", "uploading")
    .eq("claim_token", claimToken);

  return NextResponse.json(
    {
      ok: true,
      request: {
        requestId: String(row.id),
        assetId: String(row.storage_asset_id),
        eventId: String(row.event_id),
        cameraId: String(row.camera_id),
        agentEventId: row.agent_event_id ? String(row.agent_event_id) : null,
        storagePath,
        clipStartsAt: String(row.clip_starts_at),
        clipEndsAt: String(row.clip_ends_at),
        durationSeconds: Number(row.duration_seconds),
        attemptCount: Number(row.attempt_count),
        claimToken,
        signedUrl: String(signed.signedUrl),
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

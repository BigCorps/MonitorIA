import { agentAuthFailure } from "@/src/lib/agent-auth-availability";
import { measured } from "@/src/lib/origin-meter-5a";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateAgent } from "@/src/lib/agent-auth";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { buildOrdinaryProfile, ordinaryProfileAgentAllowed } from "@/src/lib/ordinary-profile";
import { eligibleProfileSync } from "@/src/lib/ordinary-auto-registry";
import { eligibleAutoMarketProfile } from "@/src/lib/ordinary-auto-market";
import { autoMarketStationConfigured } from "@/src/lib/ordinary-event-bridge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function GET(request: NextRequest) {
  return measured(5,request,()=>handleMeasured(request));
}

async function handleMeasured(request: NextRequest) {
  if (process.env.MONITORIA_ORDINARY_PROFILE_SYNC !== "1") {
    return reply({ ok: false, error: "profile_sync_disabled" }, 404);
  }
  const agent = await authenticateAgent(request).catch(agentAuthFailure);
  if (agent instanceof Response) return agent;
  if (!agent) return reply({ ok: false, error: "invalid_agent_token" }, 401);
  // Initial consumer is the Linux ordinary-event pilot, not a fiscal or Android worker.
  if (agent.platform !== "linux" || agent.androidMode) return reply({ ok: false, error: "scope_changed" }, 403);
  const url = new URL(request.url);
  const cameraId = z.string().uuid().safeParse(url.searchParams.get("cameraId"));
  const known = z.string().regex(/^[a-f0-9]{64}$/).optional().safeParse(url.searchParams.get("knownRevision") ?? undefined);
  if (!cameraId.success || !known.success) return reply({ ok: false, error: "invalid_request" }, 400);

  const configured = ordinaryProfileAgentAllowed(agent.id, process.env.MONITORIA_ORDINARY_PROFILE_AGENT_IDS) ||
    autoMarketStationConfigured(agent.organizationId, agent.id, cameraId.data);
  if (!configured && !await eligibleProfileSync({ organizationId: agent.organizationId, agentId: agent.id, cameraId: cameraId.data }))
    return reply({ ok: false, error: "scope_changed" }, 403);
  const db = createAdminClient();
  const org = agent.organizationId;
  const camera = cameraId.data;
  // Verify live assignment, organization, site and entitlement on EVERY request,
  // including unchanged revisions. No arbitrary profile ID lookup.
  const [link, row, entitlement, site] = await Promise.all([
    db.from("agent_cameras").select("camera_id").eq("agent_id", agent.id).eq("camera_id", camera).eq("enabled", true).maybeSingle(),
    db.from("cameras").select("id,intelligence_mode,scene_density").eq("id", camera).eq("organization_id", org).eq("site_id", agent.siteId).maybeSingle(),
    db.from("camera_entitlements").select("monitoring_allowed").eq("camera_id", camera).eq("organization_id", org).maybeSingle(),
    db.from("sites").select("timezone").eq("id", agent.siteId).eq("organization_id", org).maybeSingle(),
  ]);
  if (link.error || row.error || entitlement.error || site.error) return reply({ ok: false, error: "profile_unavailable" }, 503);
  if (!link.data || !row.data || !site.data || entitlement.data?.monitoring_allowed !== true)
    return reply({ ok: false, error: "scope_changed" }, 403);
  const active = await db.from("camera_profiles")
    .select("id,version,environment_description,monitoring_goals,ignore_instructions,profile_metadata")
    .eq("organization_id", org).eq("camera_id", camera).eq("is_active", true).maybeSingle();
  if (active.error) return reply({ ok: false, error: "profile_unavailable" }, 503);
  if (!active.data) return reply({ ok: false, error: "active_profile_required" }, 409);
  const zones = await db.from("camera_zones")
    .select("id,name,zone_type,person_role_hint,polygon,description")
    .eq("organization_id", org).eq("camera_profile_id", active.data.id)
    .order("sort_order", { ascending: true }).order("id", { ascending: true });
  if (zones.error || !zones.data) return reply({ ok: false, error: "profile_unavailable" }, 503);
  try {
    const result = buildOrdinaryProfile({
      organizationId: org, cameraId: camera, profile: active.data, zones: zones.data,
      timezone: String(site.data.timezone), intelligenceMode: row.data.intelligence_mode,
      sceneDensity: row.data.scene_density,
    });
    if (!configured && !eligibleAutoMarketProfile({
      cameraId: camera, monitoringGoals: result.profile.monitoringGoals,
      zones: result.profile.zones.map(z => ({ type: z.zone_type, personRoleHint: z.personRoleHint, description: z.description })),
    }, camera)) return reply({ ok: false, error: "scope_changed" }, 403);
    if (known.data === result.revision) return reply({ ok: true, unchanged: true, revision: result.revision });
    return reply({ ok: true, unchanged: false, ...result });
  } catch {
    return reply({ ok: false, error: "profile_contract_invalid" }, 409);
  }
}


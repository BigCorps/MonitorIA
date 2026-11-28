"use server";

import { z } from "zod";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createAdminClient } from "@/src/lib/supabase/admin";

const uuid = z.string().uuid();
const pending = ["pending", "waiting", "ready", "confirm"];
const clear = { browser_key: null, agent_key: null, envelope: null };

async function authorize(agentId: string) {
  if (!uuid.safeParse(agentId).success) return null;
  const user = await requireAuthenticatedUser();
  const org = await getCurrentOrganization(user.id);
  if (!org || !["owner", "admin"].includes(org.role)) return null;
  const db = createAdminClient();
  const { data: agent } = await db.from("agents").select("id,status,version")
    .eq("id", agentId).eq("organization_id", org.id).eq("platform", "win32").neq("status", "disabled").maybeSingle();
  if (!agent) return null;
  return { db, user, agent };
}

export async function listRtmpAgents(siteId?: string) {
  if (siteId && !uuid.safeParse(siteId).success) return [];
  const user = await requireAuthenticatedUser();
  const org = await getCurrentOrganization(user.id);
  if (!org || !["owner", "admin"].includes(org.role)) return [];
  let query = createAdminClient().from("agents").select("id,name,site:sites(name)")
    .eq("organization_id", org.id).eq("platform", "win32").in("version", ["1.0.8", "1.0.9"]).eq("status", "online");
  if (siteId) query = query.eq("site_id", siteId);
  const { data } = await query.limit(64);
  return (data ?? []).map((entry) => ({
    id: String(entry.id), name: String(entry.name),
    siteName: (Array.isArray(entry.site) ? entry.site[0]?.name : (entry.site as { name?: string } | null)?.name) ?? "Local",
  }));
}

export async function startRtmpSetup(agentId: string, browserKey: string, replace?: string) {
  if (!/^B[A-Za-z0-9_-]{86}$/.test(browserKey) || (replace != null && !uuid.safeParse(replace).success)) return null;
  const authorized = await authorize(agentId);
  if (!authorized || !["1.0.8", "1.0.9"].includes(authorized.agent.version) || authorized.agent.status !== "online") return null;
  const { db, user } = authorized;
  let cameraId: string | null = null;
  if (replace) {
    const { data } = await db.from("agent_rtmp_setups").select("camera_id")
      .eq("agent_id", agentId).eq("id", replace).in("state", ["connected", "revoked"]).maybeSingle();
    if (!data?.camera_id) return null;
    cameraId = data.camera_id;
  }
  const now = new Date().toISOString();
  await db.from("agent_rtmp_setups").update({ ...clear, state: "failed" })
    .eq("agent_id", agentId).in("state", pending).lte("expires_at", now);
  const { data } = await db.from("agent_rtmp_setups").insert({
    agent_id: agentId, created_by: user.id, browser_key: browserKey, camera_id: cameraId,
  }).select("id").maybeSingle();
  return data?.id as string | undefined ?? null;
}

export async function getRtmpSetup(agentId: string, id: string) {
  if (!uuid.safeParse(id).success) return null;
  const authorized = await authorize(agentId);
  if (!authorized) return null;
  const { data } = await authorized.db.from("agent_rtmp_setups")
    .select("state,agent_key,envelope,failure,expires_at")
    .eq("agent_id", agentId).eq("id", id).eq("created_by", authorized.user.id).maybeSingle();
  if (!data) return null;
  if (pending.includes(data.state) && Date.parse(data.expires_at) <= Date.now()) {
    await authorized.db.from("agent_rtmp_setups").update({ ...clear, state: "failed" })
      .eq("agent_id", agentId).eq("id", id).eq("created_by", authorized.user.id)
      .in("state", pending).lte("expires_at", new Date().toISOString());
    return null;
  }
  return data;
}

export async function confirmRtmpSetup(agentId: string, id: string) {
  if (!uuid.safeParse(id).success) return false;
  const authorized = await authorize(agentId);
  if (!authorized) return false;
  const { data } = await authorized.db.from("agent_rtmp_setups").update({ state: "confirm", ...clear })
    .eq("agent_id", agentId).eq("id", id).eq("created_by", authorized.user.id)
    .eq("state", "ready").gt("expires_at", new Date().toISOString()).select("id").maybeSingle();
  return Boolean(data);
}

export async function listRtmpSetups(agentId: string) {
  const authorized = await authorize(agentId);
  if (!authorized || !["1.0.8", "1.0.9"].includes(authorized.agent.version)) return [];
  const { data } = await authorized.db.from("agent_rtmp_setups").select("id,state,network_changed,camera:cameras(name)")
    .eq("agent_id", agentId).in("state", ["connected", "revoke", "revoked"])
    .not("camera_id", "is", null).order("expires_at", { ascending: false }).limit(64);
  return (data ?? []).map((entry) => ({
    id: String(entry.id), state: String(entry.state), networkChanged: entry.network_changed === true,
    name: (Array.isArray(entry.camera) ? entry.camera[0]?.name : (entry.camera as { name?: string } | null)?.name) ?? "Câmera sem senha",
  }));
}

export async function revokeRtmpSetup(agentId: string, id: string, cancel = false) {
  if (!uuid.safeParse(id).success) return false;
  const authorized = await authorize(agentId);
  if (!authorized) return false;
  let query = authorized.db.from("agent_rtmp_setups").update({ ...clear, state: cancel ? "failed" : "revoke" })
    .eq("agent_id", agentId).eq("id", id);
  query = cancel ? query.eq("created_by", authorized.user.id).in("state", ["pending", "waiting", "ready"]) : query.eq("state", "connected");
  const { data } = await query.select("id").maybeSingle();
  return Boolean(data);
}

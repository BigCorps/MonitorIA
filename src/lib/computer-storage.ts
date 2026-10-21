import { createClient } from "@/src/lib/supabase/server";
import { AGENT_HEALTH_MAX_AGE_MS, classifyAgentDiskWarning } from "./agent-storage-status";

export async function getComputerStorage(organizationId: string) {
  const db = await createClient();
  const gate = await db.rpc("current_dashboard_context");
  if (gate.error) throw new Error("computer_storage_unavailable");
  const { data, error } = await db.from("agents").select("id,name")
    .eq("organization_id", organizationId).order("created_at").limit(100);
  if (error) throw new Error("computer_storage_unavailable");
  return Promise.all((data ?? []).map(async agent => {
    const { data: health, error: healthError } = await db.from("agent_health")
      .select("recorded_at,disk_free_bytes").eq("organization_id", organizationId)
      .eq("agent_id", agent.id).order("recorded_at", { ascending: false }).limit(1).maybeSingle();
    const raw = health?.disk_free_bytes;
    const freeBytes = raw == null ? null : Number(raw);
    const valid = !healthError && freeBytes !== null && Number.isFinite(freeBytes) && freeBytes >= 0;
    const observed = Date.parse(health?.recorded_at ?? "");
    const now = Date.now();
    const recent = valid && Number.isFinite(observed) && observed <= now + 60000 && now - observed <= AGENT_HEALTH_MAX_AGE_MS;
    return { id: agent.id, name: agent.name || "Computador conectado", freeBytes: valid ? freeBytes : null,
      recordedAt: healthError ? null : health?.recorded_at ?? null, recent,
      warning: recent ? classifyAgentDiskWarning(freeBytes, health?.recorded_at, now)?.level ?? null : null };
  }));
}

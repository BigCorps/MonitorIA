import "server-only";
import { createClient } from "@/src/lib/supabase/server";
import { classifyAgentDiskWarning, type AgentDiskWarning } from "./agent-storage-status";

/** Read-only, organization-scoped and recent. Missing/offline telemetry is not a disk warning. */
export async function getAgentDiskWarnings(organizationId: string): Promise<AgentDiskWarning[]> {
  const supabase = await createClient();
  const { data: agents, error } = await supabase.from("agents")
    .select("id,name").eq("organization_id", organizationId)
    .order("created_at", { ascending: true }).limit(100);
  if (error) {
    console.error("Falha ao consultar computadores da organização:", error.code);
    return [];
  }
  const nowMs = Date.now();
  const result = await Promise.all((agents ?? []).map(async (agent) => {
    const { data: latest, error: healthError } = await supabase.from("agent_health")
      .select("recorded_at,disk_free_bytes")
      .eq("organization_id", organizationId).eq("agent_id", agent.id)
      .order("recorded_at", { ascending: false }).limit(1).maybeSingle();
    if (healthError) {
      console.error("Falha ao consultar armazenamento do computador:", healthError.code);
      return null;
    }
    const diskFreeBytes = typeof latest?.disk_free_bytes === "number"
      ? latest.disk_free_bytes
      : latest?.disk_free_bytes == null ? null : Number(latest.disk_free_bytes);
    const health = classifyAgentDiskWarning(diskFreeBytes, latest?.recorded_at ?? null, nowMs);
    if (!health) return null;
    return { agentId: String(agent.id), agentName: String(agent.name || "Computador conectado"),
      ...health } satisfies AgentDiskWarning;
  }));
  const severity: Record<AgentDiskWarning["level"], number> = {
    critical: 0, warning: 1, attention: 2,
  };
  return result.filter((item): item is AgentDiskWarning => item !== null)
    .sort((a, b) => severity[a.level] - severity[b.level] || a.freeGb - b.freeGb);
}

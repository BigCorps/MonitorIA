import "server-only";
import { createClient } from "@/src/lib/supabase/server";
import { classifyAgentDiskWarning, type AgentDiskWarning } from "./agent-storage-status";

/** The cloud receiver's disk is managed by MonitorIA, never by the customer. */
export async function getCustomerComputerAgents(organizationId: string) {
  const supabase = await createClient();
  const [{ data: agents, error }, cloudRequests] = await Promise.all([
    supabase.from("agents")
      .select("id,name,platform,status,metadata").eq("organization_id", organizationId)
      .order("created_at", { ascending: true }).limit(100),
    supabase.from("cloud_assisted_requests").select("agent_id")
      .eq("organization_id", organizationId).not("agent_id", "is", null).limit(100),
  ]);
  if (error) throw new Error("customer_computers_unavailable");
  const cloudAgentIds = new Set((cloudRequests.data ?? [])
    .map(row => row.agent_id).filter((id): id is string => typeof id === "string"));
  return (agents ?? []).filter(agent => {
    if (agent.status === "disabled" || cloudAgentIds.has(agent.id)) return false;
    const name = agent.name ?? "";
    if (/^MonitorIA cloud [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name)) return false;
    // Existing managed hosts and the assisted Inference pilot, including future sites.
    // Never classify an arbitrary Linux computer as a managed VM.
    const hostname = typeof agent.metadata?.hostname === "string"
      ? agent.metadata.hostname.toLowerCase() : "";
    if (agent.platform === "linux" &&
        (["vmmonitoria", "inference.vps.datavirtua.com.br", "vm-monitoria-cloud-01.vps.datavirtua.com.br"].includes(hostname) ||
        /^MonitorIA Inference - .+$/i.test(name))) return false;
    return true;
  }).map(({ id, name }) => ({ id, name }));
}

/** Read-only, organization-scoped and recent. Missing/offline telemetry is not a disk warning. */
export async function getAgentDiskWarnings(organizationId: string): Promise<AgentDiskWarning[]> {
  const supabase = await createClient();
  let agents: Awaited<ReturnType<typeof getCustomerComputerAgents>>;
  try { agents = await getCustomerComputerAgents(organizationId); }
  catch { return []; }
  const nowMs = Date.now();
  const result = await Promise.all(agents.map(async (agent) => {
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

import { createHash } from "node:crypto";
import { createAdminClient } from "./supabase/admin";

type Scope = { organizationId: string; agentId: string; cameraId: string };
export const autoRegistryEnabled = () =>
  process.env.MONITORIA_ORDINARY_EVENTS_ENABLED === "1" &&
  process.env.MONITORIA_ORDINARY_AUTO_MARKET_ENABLED === "1" &&
  process.env.MONITORIA_ORDINARY_AUTO_REGISTRY_ENABLED === "1";

export async function lookupAutoScope(scope: Scope | null, authorization?: string | null): Promise<Scope | null> {
  if (!autoRegistryEnabled()) return null;
  const token = authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if ((!scope && !token) || (scope && token)) return null;
  try {
    const { data, error } = await createAdminClient().rpc("ordinary_auto_lookup", {
      p_org: scope?.organizationId ?? null, p_agent: scope?.agentId ?? null, p_camera: scope?.cameraId ?? null,
      p_digest: token ? createHash("sha256").update(token).digest("hex") : null,
    });
    if (error || !data || typeof data !== "object") return null;
    if (scope && (data.organizationId !== scope.organizationId ||
      data.agentId !== scope.agentId || data.cameraId !== scope.cameraId)) return null;
    return data as Scope;
  } catch { return null; }
}

export async function eligibleProfileSync(scope: Scope): Promise<boolean> {
  if (!autoRegistryEnabled()) return false;
  try {
    const { data, error } = await createAdminClient().rpc("ordinary_auto_candidate", {
      p_org: scope.organizationId, p_agent: scope.agentId, p_camera: scope.cameraId,
    });
    return !error && data === true;
  } catch { return false; }
}

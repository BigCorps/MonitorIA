import { MARKET_JOURNEY_GOAL } from "./dreams-market-visual-pilot";
import type { AuthenticatedAgentCamera } from "./agent-camera";

type Profile = { cameraId: string; monitoringGoals: readonly string[]; zones: readonly {
  type: string; personRoleHint?: string; description?: string;
}[] };

/** Exact goal used by the existing selective SQL fallback. A camera name,
 * lack of receipts, or plan alone is never enough to opt into live. */
export function eligibleAutoMarketProfile(profile: Profile, cameraId: string): boolean {
  return profile.cameraId === cameraId &&
    profile.monitoringGoals.includes(MARKET_JOURNEY_GOAL) &&
    profile.zones.some(z => z.type === "entry" || z.type === "exit") &&
    profile.zones.some(z => z.type === "general" &&
      (z.personRoleHint === "customer" || z.personRoleHint === "shared")) &&
    profile.zones.some(z => z.type === "general" &&
      (z.description ?? "").includes("[monitoria:mercadorias]"));
}

/** Conservative exclusion even for draft/paused bindings: no receipts
 * is not evidence that a camera is non-fiscal. File imports (Onii)
 * share agent_pdv_terminals. Unknown DB results do not grant live. */
export async function hasNoFiscalBinding(input: AuthenticatedAgentCamera, cameraId: string): Promise<boolean> {
  if (input.camera.id !== cameraId) return false;
  try {
    const [official, local] = await Promise.all([
      input.supabase.from("pdv_legal_camera_bindings").select("camera_id")
        .eq("organization_id", input.camera.organizationId).eq("camera_id", cameraId).limit(1),
      input.supabase.from("agent_pdv_terminals").select("camera_id").eq("camera_id", cameraId).limit(1),
    ]);
    return !official.error && !local.error && Array.isArray(official.data) && official.data.length === 0 &&
      Array.isArray(local.data) && local.data.length === 0;
  } catch { return false; }
}

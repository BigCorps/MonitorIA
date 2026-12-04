import "server-only";
import { createAdminClient } from "./supabase/admin";
import { isVipMosaicOperationalReady } from "./vip-mosaic-operational-settings";
import type { MosaicOnboardingStatus } from "./vip-mosaic-onboarding-contract";

export async function readVipMosaicOnboardingState(organizationId: string) {
  const db = createAdminClient();
  const args = { p_org: organizationId };
  const [{ data, error }, synchronization] = await Promise.all([
    db.rpc("read_vip_mosaic_onboarding", args),
    db.rpc("read_vip_mosaic_setup_map_status", args),
  ]);
  if (error || synchronization.error || !data) return { data: null, error: error ?? synchronization.error };
  const state: MosaicOnboardingStatus = { ...data, synchronization: synchronization.data };
  if (!state.installation || !await isVipMosaicOperationalReady(db, state.installation)) {
    return { data: { ...state, operationalAllowed: false, monitoring: false }, error: null };
  }
  return { data: state, error: null };
}

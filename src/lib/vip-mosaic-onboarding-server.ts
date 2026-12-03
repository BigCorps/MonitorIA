import "server-only";
import { createAdminClient } from "./supabase/admin";
import { isVipMosaicOperationalReady } from "./vip-mosaic-operational-settings";
import type { MosaicOnboardingStatus } from "./vip-mosaic-onboarding-contract";

export async function readVipMosaicOnboardingState(organizationId: string) {
  const { data, error } = await createAdminClient().rpc("read_vip_mosaic_onboarding", { p_org: organizationId });
  if (error || !data) return { data: null, error };
  const state: MosaicOnboardingStatus = data;
  if (!state.installation || !isVipMosaicOperationalReady(state.installation)) {
    return { data: { ...state, operationalAllowed: false, monitoring: false }, error: null };
  }
  return { data: state, error: null };
}

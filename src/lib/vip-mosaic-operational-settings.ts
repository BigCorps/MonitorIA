import "server-only";
import { configuredMonitoriaVisionModel, VIP_LING_MODEL } from "@/src/ai/model-policy";
import type { createAdminClient } from "./supabase/admin";

export function isVipMosaicOperationalInstallation(agentId: string) {
  return process.env.MONITORIA_VIP_MOSAIC_FIXED_PILOT_AGENT_IDS?.split(",")
    .some((value) => value.trim() === agentId) === true;
}

export function vipMosaicDeliveryEnabled() {
  const reserve = Number(process.env.MONITORIA_VIP_MOSAIC_CALL_RESERVE_MICRO_USD);
  const providerKey = configuredMonitoriaVisionModel("vip") === VIP_LING_MODEL
    ? process.env.DEEPINFRA_API_KEY : process.env.OPENAI_API_KEY;
  return Number.isSafeInteger(reserve) && reserve > 0 && !!providerKey?.trim() &&
    process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED === "true" &&
    process.env.MONITORIA_VIP_MOSAIC_EVIDENCE_ENABLED === "true" &&
    process.env.MONITORIA_VIP_MOSAIC_PUBLICATION_ENABLED === "true";
}

export async function isVipMosaicOperationalReady(db: ReturnType<typeof createAdminClient>, agentId: string, options?: { legacyTrial: boolean }) {
  if (!vipMosaicDeliveryEnabled()) return false;
  const { data, error } = await db.rpc("read_vip_mosaic_managed_policy", { p_agent: agentId });
  return !error && (data ? !options?.legacyTrial && data.allowed === true : isVipMosaicOperationalInstallation(agentId));
}

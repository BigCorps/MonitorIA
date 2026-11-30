import "server-only";
import { configuredMonitoriaVisionModel, VIP_LING_MODEL } from "@/src/ai/model-policy";

export function isVipMosaicOperationalInstallation(agentId: string) {
  return process.env.MONITORIA_VIP_MOSAIC_FIXED_PILOT_AGENT_IDS?.split(",")
    .some((value) => value.trim() === agentId) === true;
}

export function isVipMosaicOperationalReady(agentId: string) {
  const reserve = Number(process.env.MONITORIA_VIP_MOSAIC_CALL_RESERVE_MICRO_USD);
  const providerKey = configuredMonitoriaVisionModel("vip") === VIP_LING_MODEL
    ? process.env.DEEPINFRA_API_KEY : process.env.OPENAI_API_KEY;
  return isVipMosaicOperationalInstallation(agentId) &&
    process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED === "true" &&
    process.env.MONITORIA_VIP_MOSAIC_EVIDENCE_ENABLED === "true" &&
    process.env.MONITORIA_VIP_MOSAIC_PUBLICATION_ENABLED === "true" &&
    Number.isSafeInteger(reserve) && reserve > 0 && !!providerKey?.trim();
}

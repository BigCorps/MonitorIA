export function useVipMosaicRc7Onboarding(organizationId: string) {
  return process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED === "true" &&
    (process.env.MONITORIA_VIP_MOSAIC_RC7_ONBOARDING_ORGANIZATION_IDS ?? "").split(",")
      .some((value) => value.trim().toLowerCase() === organizationId.toLowerCase());
}

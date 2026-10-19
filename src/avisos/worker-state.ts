/** Coarse worker readiness only. Every send still requires the database's
 * tenant allowlist, rule recipient, device/phone consent and budget gates. */
export function avisoPilotRuntimeAuthorized(status: Record<string, unknown> | null): status is Record<string, unknown> {
  return status?.deliveryEnabled === true &&
    typeof status.globalDailyLimit === "number" &&
    Number.isSafeInteger(status.globalDailyLimit) &&
    status.globalDailyLimit >= 1 && status.globalDailyLimit <= 10 &&
    typeof status.enabledPilotCount === "number" &&
    Number.isSafeInteger(status.enabledPilotCount) && status.enabledPilotCount >= 1;
}

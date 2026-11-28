import { createHash, randomBytes } from "node:crypto";
import { protectCommercialEnabled, protectProductionEnabled } from "./release";

export function protectInstallationEnabled(env: Record<string, string | undefined> = process.env) {
  return protectCommercialEnabled(env) && (env.VERCEL_ENV === "production"
    ? protectProductionEnabled(env) && env.MONITORIA_PROTECT_INSTALLATION_ENABLED === "true"
    : env.MONITORIA_PROTECT_INSTALLATION_PREVIEW === "true");
}

export function protectPreviewAuthOrigin(next: string) {
  if (next !== "/protect/start" || process.env.VERCEL_ENV === "production" || !protectCommercialEnabled()) return null;
  const configured = process.env.MONITORIA_PROTECT_TEST_ORIGIN;
  if (!configured) return null;
  try {
    const url = new URL(configured);
    return url.protocol === "https:" && url.origin === configured ? configured : null;
  } catch { return null; }
}

export const protectPairingCodePattern = /^MTP-[A-Za-z0-9_-]{22}$/;
export const protectInstallationTokenPattern = /^mtp_[A-Za-z0-9_-]{43}$/;

export function newProtectPairingCode() {
  return "MTP-" + randomBytes(16).toString("base64url");
}

export function newProtectInstallationToken() {
  return "mtp_" + randomBytes(32).toString("base64url");
}

export function protectCredentialHash(kind: "pair" | "installation", credential: string) {
  return createHash("sha256").update("monitoria-protect:" + kind + ":" + credential).digest("hex");
}

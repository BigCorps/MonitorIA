import { createHash, randomBytes } from "node:crypto";

export function protectInstallationPreviewEnabled() {
  return process.env.VERCEL_ENV !== "production" &&
    process.env.MONITORIA_PROTECT_COMMERCIAL_PREVIEW === "true" &&
    process.env.MONITORIA_PROTECT_INSTALLATION_PREVIEW === "true";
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

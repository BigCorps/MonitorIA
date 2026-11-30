
type ProtectEnvironment = Record<string, string | undefined>;

export const protectInstaller = {
  version: "1.0.3",
  url: "https://github.com/BigCorps/MonitorIA-Downloads/releases/download/protect-windows-1.0.3-homologacao/MonitorIA-Protect-1.0.3-Setup.exe",
  sha256: "b365030d904c58f5c201a897dfd93318c2c9b23b0c3e71440d87021f93bd6490",
};

export function protectProductionEnabled(env: ProtectEnvironment = process.env) {
  return env.VERCEL_ENV === "production" &&
    env.MONITORIA_PROTECT_RELEASE_ENABLED === "true" &&
    env.MONITORIA_PROTECT_SIGNED_DOWNLOAD_READY === "true";
}

export function protectCommercialEnabled(env: ProtectEnvironment = process.env) {
  return env.VERCEL_ENV === "production"
    ? protectProductionEnabled(env)
    : env.MONITORIA_PROTECT_COMMERCIAL_PREVIEW === "true";
}

export function protectGeneralEnabled(env: ProtectEnvironment = process.env) {
  return protectProductionEnabled(env) && env.MONITORIA_PROTECT_GENERAL_AVAILABILITY_ENABLED === "true";
}

export function protectReleaseAccountAllowed(organizationId: string, env: ProtectEnvironment = process.env) {
  return !protectProductionEnabled(env) || protectGeneralEnabled(env) || protectReleaseOrg(env) === organizationId;
}

export function protectReleaseOrg(env: ProtectEnvironment = process.env) {
  const organization = env.MONITORIA_PROTECT_RELEASE_ORG?.trim().toLowerCase();
  return protectProductionEnabled(env) && organization && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(organization)
    ? organization : null;
}

export function protectReleaseEmailAllowed(email: string | undefined, env: ProtectEnvironment = process.env) {
  const configured = env.MONITORIA_PROTECT_RELEASE_SIGNUP_EMAIL?.trim().toLowerCase();
  return protectGeneralEnabled(env) || Boolean(protectProductionEnabled(env) && configured && email?.trim().toLowerCase() === configured);
}

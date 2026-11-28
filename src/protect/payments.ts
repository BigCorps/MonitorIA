import { z } from "zod";
import { protectGeneralEnabled, protectReleaseOrg } from "./release";

export function protectPixPreviewOrganization(env: Record<string, string | undefined> = process.env) {
  const org = z.string().uuid().safeParse(env.MONITORIA_PROTECT_PIX_PREVIEW_ORG?.trim());
  return env.VERCEL_ENV !== "production" && env.MONITORIA_PROTECT_COMMERCIAL_PREVIEW === "true" &&
    env.MONITORIA_PROTECT_PIX_PREVIEW === "true" && org.success ? org.data.toLowerCase() : null;
}

export function protectPixOrganization(env: Record<string, string | undefined> = process.env) {
  if (env.VERCEL_ENV !== "production") return protectPixPreviewOrganization(env);
  return env.MONITORIA_PROTECT_PIX_RELEASE_ENABLED === "true" ? protectReleaseOrg(env) : null;
}

export function protectPixGlobalEnabled(env: Record<string, string | undefined> = process.env) {
  return protectGeneralEnabled(env) && env.MONITORIA_PROTECT_PIX_RELEASE_ENABLED === "true";
}

export function protectPixAllowed(organizationId: string, env: Record<string, string | undefined> = process.env) {
  return protectPixGlobalEnabled(env) || protectPixOrganization(env) === organizationId;
}

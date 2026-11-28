import { z } from "zod";

export function protectPixPreviewOrganization(env: Record<string, string | undefined> = process.env) {
  const org = z.string().uuid().safeParse(env.MONITORIA_PROTECT_PIX_PREVIEW_ORG?.trim());
  return env.VERCEL_ENV !== "production" && env.MONITORIA_PROTECT_COMMERCIAL_PREVIEW === "true" &&
    env.MONITORIA_PROTECT_PIX_PREVIEW === "true" && org.success ? org.data.toLowerCase() : null;
}

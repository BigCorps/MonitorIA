type PreviewEnvironment = Record<string, string | undefined>;

// This branch is for qualification only, not for production activation.
export function commercialPreviewEnabled(env: PreviewEnvironment = process.env) {
  return env.VERCEL_ENV === "preview" && env.MONITORIA_COMMERCIAL_PREVIEW_ENABLED === "1";
}

export function partnerPreviewEnabled(env: PreviewEnvironment = process.env) {
  return env.VERCEL_ENV === "preview" && env.MONITORIA_PARTNER_PREVIEW_ENABLED === "1";
}

export function partnerPreviewWritesEnabled(env: PreviewEnvironment = process.env) {
  if (!partnerPreviewEnabled(env) || env.MONITORIA_PARTNER_PREVIEW_WRITES_ENABLED !== "1") return false;
  const origin = env.MONITORIA_PARTNER_HUB_URL;
  if (!origin || origin !== env.MONITORIA_PARTNER_PREVIEW_ISOLATED_ORIGIN) return false;
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && /^[a-z0-9]+\.supabase\.co$/.test(url.hostname)
      && url.hostname !== "qyonozbroekuqlotqcbm.supabase.co"
      && url.hostname !== "xwejfayeackbrilipgrj.supabase.co"
      && !url.username && !url.password && !url.port && url.pathname === "/" && !url.search && !url.hash;
  } catch { return false; }
}

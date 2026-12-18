export type DashboardContext = { organizationId: string | null; variant: "standard" | "vip" | null; selectionRequired: boolean };
export function parseDashboardContext(value: unknown): DashboardContext | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.selectionRequired !== "boolean") return null;
  if (v.organizationId === null && v.variant === null) return { organizationId: null, variant: null, selectionRequired: v.selectionRequired };
  if (typeof v.organizationId !== "string" || !/^[0-9a-f-]{36}$/i.test(v.organizationId) || !["standard", "vip"].includes(String(v.variant))) return null;
  return { organizationId: v.organizationId, variant: v.variant as "standard" | "vip", selectionRequired: false };
}
/** Only backend membership/project context selects the private panel's origin.
 * Auth stays on the existing RP/PKCE origin; public pages never move by plan. */
export function dashboardOriginRedirect(href: string, context: DashboardContext, production: boolean) {
  const url = new URL(href);
  if (!production || !["monitoria.cam", "vip.monitoria.cam"].includes(url.hostname) || !context.variant) return null;
  if (!(url.pathname === "/dashboard" || url.pathname.startsWith("/dashboard/") || url.pathname.startsWith("/avisos/e/"))) return null;
  const host = context.variant === "vip" ? "vip.monitoria.cam" : "monitoria.cam";
  if (url.hostname === host) return null;
  url.protocol = "https:"; url.hostname = host; url.port = "";
  return url;
}

// PostgREST's explicit rejection means the JWT is no longer sufficient;
// transport/other database errors must continue to fail closed, not log out.
export function dashboardContextRequiresLogin(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: unknown; message?: unknown };
  return value.code === "P0001" && value.message === "authentication_required";
}

export function dashboardSessionRecoveryUrl(href: string): URL {
  const url = new URL(href);
  const next = url.pathname + url.search;
  if (url.hostname.toLowerCase() === "vip.monitoria.cam") {
    url.protocol = "https:";
    url.hostname = "monitoria.cam";
    url.port = "";
  }
  url.pathname = "/login";
  url.search = "";
  url.hash = "";
  url.searchParams.set("next", next);
  return url;
}

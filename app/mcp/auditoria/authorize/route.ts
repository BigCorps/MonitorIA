import { createAdminClient } from "@/src/lib/supabase/admin";
import { createClient } from "@/src/lib/supabase/server";
import { config, denied, headers } from "@/src/video-audit/config";
import { consent } from "@/src/video-audit/oauth";

export const dynamic = "force-dynamic";
async function handle(req: Request) {
  const cfg = config(req);
  if (!cfg) return denied(404);
  try {
    const db = await createClient();
    const { data, error } = await db.auth.getUser();
    if (error || !data.user) {
      if (req.method !== "GET") return denied(401);
      const login = new URL("/login", cfg.origin);
      login.searchParams.set(
        "next",
        "/mcp/auditoria/authorize" + new URL(req.url).search,
      );
      return new Response(null, {
        status: 303,
        headers: { ...headers, Location: login.href },
      });
    }
    const { data: claims, error: failed } = await db.auth.getClaims();
    if (
      failed ||
      claims?.claims.sub !== data.user.id ||
      claims.claims.client_id ||
      claims.claims.role !== "authenticated" ||
      data.user.is_anonymous
    )
      return denied();
    const assurance = await db.auth.mfa.getAuthenticatorAssuranceLevel();
    const settings = await db.rpc("get_current_user_auth_settings");
    if (
      assurance.error ||
      settings.error ||
      typeof settings.data?.effective_mfa_required !== "boolean"
    )
      return denied();
    if (
      (assurance.data.nextLevel === "aal2" ||
        settings.data.effective_mfa_required ||
        claims.claims.mfa_required === true) &&
      assurance.data.currentLevel !== "aal2"
    ) {
      if (req.method !== "GET") return denied();
      const mfa = new URL("/auth/mfa", cfg.origin);
      mfa.searchParams.set(
        "next",
        "/mcp/auditoria/authorize" + new URL(req.url).search,
      );
      return new Response(null, {
        status: 303,
        headers: { ...headers, Location: mfa.href },
      });
    }
    return await consent(req, cfg, data.user.id, createAdminClient());
  } catch {
    return denied(503, "temporarily_unavailable");
  }
}
export const GET = handle;
export const POST = handle;

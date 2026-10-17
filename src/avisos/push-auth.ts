import { selectAvisoOrganization } from "./active-organization";
import { createClient } from "../lib/supabase/server";
import { PushAccessError, type PushActor } from "./push-server";
import { parseDashboardContext } from "../lib/dashboard-origin";

/** Fresh validated Auth user + user-scoped organization lookup; metadata is never authorization. */
export async function requirePushActor(request?: Request): Promise<PushActor> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new PushAccessError(401, "authentication_required");
  const settings = await supabase.rpc("get_current_user_auth_settings");
  if (settings.error || !settings.data || typeof settings.data !== "object" || Array.isArray(settings.data) || typeof settings.data.effective_mfa_required !== "boolean") throw new PushAccessError(503, "auth_unavailable");
  const assurance = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (assurance.error || !["aal1", "aal2"].includes(assurance.data?.currentLevel ?? "")) throw new PushAccessError(503, "auth_unavailable");
  if (settings.data.effective_mfa_required === true && assurance.data?.currentLevel !== "aal2") throw new PushAccessError(403, "mfa_required");
  const memberships = await supabase.from("organization_members")
    .select("organization_id").eq("user_id", data.user.id).limit(101);
  if (memberships.error || !Array.isArray(memberships.data)) throw new PushAccessError(503, "organization_unavailable");
  if (memberships.data.length > 100) throw new PushAccessError(403, "active_organization_required");
  // Explicit HTTPS request header, scoped to this call. It never grants membership.
  // No metadata, first-membership default or cross-origin organization cookie.
  let selected = request?.headers.get("x-monitoria-organization");
  if (!selected && memberships.data.length > 1) {
    const context = await supabase.rpc("aviso_select_organization");
    if (!context.error && typeof context.data === "string") selected = context.data;
  }
  let organizationId: string;
  try { organizationId = selectAvisoOrganization(memberships.data, selected); }
  catch (error) { throw new PushAccessError(403, error instanceof Error ? error.message : "organization_unavailable"); }
  // Device enrollment must use the same backend-selected track as the panel.
  // A VIP label or an arbitrary client-supplied app ID never selects the app.
  if (request) {
    const origin = new URL(request.url).origin;
    if (["https://monitoria.cam", "https://vip.monitoria.cam"].includes(origin)) {
      const routing = await supabase.rpc("current_dashboard_context");
      const context = !routing.error ? parseDashboardContext(routing.data) : null;
      if (!context || context.organizationId !== organizationId) throw new PushAccessError(409, "push_context_changed");
      const expected = context.variant === "vip" ? "https://vip.monitoria.cam" : "https://monitoria.cam";
      if (origin !== expected) throw new PushAccessError(409, "push_origin_mismatch");
    }
  }
  const claims = await supabase.auth.getClaims();
  const sessionId = claims.data?.claims?.session_id;
  if (claims.error || typeof sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(sessionId)) throw new PushAccessError(401, "authentication_required");
  return { userId: data.user.id, organizationId, sessionId };
}


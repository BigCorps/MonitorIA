import { createClient } from "../lib/supabase/server";
import { PushAccessError, type PushActor } from "./push-server";

/** Fresh validated Auth user + user-scoped organization lookup; metadata is never authorization. */
export async function requirePushActor(): Promise<PushActor> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new PushAccessError(401, "authentication_required");
  const settings = await supabase.rpc("get_current_user_auth_settings");
  if (settings.error || !settings.data || typeof settings.data !== "object" || Array.isArray(settings.data) || typeof settings.data.effective_mfa_required !== "boolean") throw new PushAccessError(503, "auth_unavailable");
  const assurance = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (assurance.error || !["aal1", "aal2"].includes(assurance.data?.currentLevel ?? "")) throw new PushAccessError(503, "auth_unavailable");
  if (settings.data.effective_mfa_required === true && assurance.data?.currentLevel !== "aal2") throw new PushAccessError(403, "mfa_required");
  // Phase 1 contract: only a single RLS-visible membership is unambiguous.
  // A future active-org selector must validate a session-bound selection against
  // these memberships. Neither first membership nor metadata is authority.
  const memberships = await supabase.from("organization_members")
    .select("organization_id").eq("user_id", data.user.id).limit(2);
  if (memberships.error || !Array.isArray(memberships.data)) throw new PushAccessError(503, "organization_unavailable");
  if (memberships.data.length === 0) throw new PushAccessError(403, "organization_required");
  if (memberships.data.length !== 1) throw new PushAccessError(403, "active_organization_required");
  const organizationId = memberships.data[0]?.organization_id;
  if (typeof organizationId !== "string" || !organizationId) throw new PushAccessError(503, "organization_unavailable");
  return { userId: data.user.id, organizationId };
}

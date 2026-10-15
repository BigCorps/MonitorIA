import { createClient } from "../lib/supabase/server";
import { getCurrentOrganization } from "../lib/dashboard-data";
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
  const organization = await getCurrentOrganization(data.user.id);
  if (!organization) throw new PushAccessError(403, "organization_required");
  return { userId: data.user.id, organizationId: organization.id };
}

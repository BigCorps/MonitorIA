import { createAdminClient } from "@/src/lib/supabase/admin";
import { createClient } from "@/src/lib/supabase/server";
import { hasVmpayVault } from "./credentials";

export function vmpayVaultAvailable() {
  return hasVmpayVault(process.env.MONITORIA_VMPAY_CREDENTIALS_KEY_B64);
}

/** Separate opt-in from the customer session; no provider/tenant from the form. */
export async function getVmpaySetupScope() {
  if (!vmpayVaultAvailable()) return null;
  const session = await createClient();
  const { data: identity, error: authError } = await session.auth.getClaims();
  const claims = identity?.claims;
  if (authError || !claims?.sub || claims.is_anonymous === true) return null;
  const userId = String(claims.sub);
  const [settings, memberships] = await Promise.all([
    session.rpc("get_current_user_auth_settings"),
    session.from("organization_members").select("organization_id,role").eq("user_id", userId).limit(2),
  ]);
  if (settings.error || typeof settings.data?.effective_mfa_required !== "boolean" ||
      (settings.data.effective_mfa_required && claims.aal !== "aal2")) return null;
  if (memberships.error || memberships.data?.length !== 1 ||
      !["owner", "admin"].includes(memberships.data[0]!.role)) return null;
  const scope = { userId, organizationId: String(memberships.data[0]!.organization_id) };
  const admin = createAdminClient();
  const { data, error } = await admin.from("vmpay_credential_setup")
    .select("configured,revision")
    .eq("organization_id", scope.organizationId)
    .eq("credential_intake_enabled", true)
    .maybeSingle();
  if (error || !data || typeof data.configured !== "boolean" || typeof data.revision !== "string")
    return null;
  return { ...scope, configured: data.configured, revision: data.revision, admin };
}

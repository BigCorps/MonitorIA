import { getAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { resolveIntegrationWindowsInstaller } from "./integration-installer-policy";

/** All scope comes from the authenticated session; no request organization ID. */
export async function getIntegrationWindowsInstaller() {
  return resolveIntegrationWindowsInstaller({
    getUser: getAuthenticatedUser,
    getOrganization: getCurrentOrganization,
    async hasMembership(userId, organizationId) {
      const client = await createClient();
      const result = await client.from("organization_members").select("organization_id")
        .eq("user_id", userId).eq("organization_id", organizationId).maybeSingle();
      if (result.error) throw new Error("integration_installer_membership_unavailable");
      return result.data?.organization_id === organizationId;
    },
    async getConnection(organizationId) {
      // This table intentionally has no authenticated SELECT grant. Membership
      // is checked first; this privileged read selects no credential fields.
      const result = await createAdminClient().from("pdv_legal_connections")
        .select("id,status").eq("organization_id", organizationId).maybeSingle();
      if (result.error) throw new Error("integration_installer_connection_unavailable");
      return result.data;
    },
  });
}

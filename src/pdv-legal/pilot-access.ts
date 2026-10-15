import { createClient } from "@/src/lib/supabase/server";
import { getAuthenticatedUser } from "@/src/lib/auth";
import { createAdminClient } from "@/src/lib/supabase/admin";

/**
 * A seleção global atual pode retornar a primeira organização. Para segredos do
 * PDV, isso é insuficiente: não aceitar sessões com múltiplas memberships.
 */
export async function getPdvPilotAdminScope() {
  const user = await getAuthenticatedUser();
  if (!user) return null;
  const client = await createClient();
  const { data, error } = await client.from("organization_members")
    .select("organization_id,role").eq("user_id", user.id).limit(2);
  if (error || !data || data.length !== 1 || !["owner", "admin"].includes(data[0]!.role))
    return null;
  return { userId: user.id, organizationId: String(data[0]!.organization_id) };
}
export async function getPdvPilotStatus(organizationId: string, userId: string) {
  if (process.env.PDV_LEGAL_PILOT_CONFIG_ENABLED !== "true" ||
      !process.env.PDV_LEGAL_CREDENTIALS_KEY_B64 ||
      !(process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID === organizationId)) return "disabled" as const;
  const scope = await getPdvPilotAdminScope();
  if (!scope || scope.organizationId !== organizationId || scope.userId !== userId)
    return "restricted" as const;
  const { data, error } = await createAdminClient().from("pdv_legal_connections")
    .select("status").eq("organization_id", organizationId).maybeSingle();
  if (error) return "schema_pending" as const;
  return data ? "configured" as const : "ready_for_configuration" as const;
}

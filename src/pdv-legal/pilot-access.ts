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

/** Purchase pilot is independent of the camera binding; paused is the existing valid
 * connection status used by the production TabletCloud worker. */
export async function getPdvPurchaseScope(){
  const scope=await getPdvPilotAdminScope();
  const e=process.env;
  if(!scope||scope.organizationId!=="551ce365-83ed-40b4-9b28-574e0adb228f"||
    e.PDV_LEGAL_PILOT_ORGANIZATION_ID!==scope.organizationId||
    e.PDV_PURCHASE_CATALOG_READ_ENABLED!=="true"||
    e.PDV_LEGAL_API_PROVIDER!=="tabletcloud"||
    e.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED!=="true"||
    !e.PDV_LEGAL_CREDENTIALS_KEY_B64||!e.PDV_LEGAL_INTEGRATION_USERNAME||!e.PDV_LEGAL_INTEGRATION_PASSWORD)return null;
  const {data,error}=await createAdminClient().from("pdv_legal_connections").select("id,status")
    .eq("organization_id",scope.organizationId).not("credential_ciphertext","is",null).neq("credential_ciphertext","").maybeSingle();
  if(error||!data?.id||data.status!=="paused")return null;
  return scope;
}

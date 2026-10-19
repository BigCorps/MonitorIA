"use server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { encryptPdvCredentials } from "@/src/pdv-legal/credentials";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { getAuthorizedPdvBranches, type PdvAuthorizedBranch } from "@/src/pdv-legal/authorized-terminals";
import { discoverTabletCloudConnection } from "@/src/pdv-legal/tabletcloud-discovery";

export type PdvPilotActionState = { status: "idle" | "error" | "saved"; message: string; branches?: PdvAuthorizedBranch[] };

export async function savePdvLegalCredentials(
  _previous: PdvPilotActionState,
  form: FormData,
): Promise<PdvPilotActionState> {
  const fail = (message: string): PdvPilotActionState => ({ status: "error", message });
  if (process.env.PDV_LEGAL_PILOT_CONFIG_ENABLED !== "true")
    return fail("Configuração ainda não liberada para este piloto.");
  const encryptionKey = process.env.PDV_LEGAL_CREDENTIALS_KEY_B64;
  if (!encryptionKey) return fail("Cofre de credenciais indisponível.");
  const scope = await getPdvPilotAdminScope();
  if (!scope || !process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID ||
      process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID !== scope.organizationId)
    return fail("Apenas a organização piloto autorizada pode configurar.");
  const code = String(form.get("code") ?? "").trim();
  const apiToken = String(form.get("apiToken") ?? "").trim();
  const clientId = code; // Internal legacy envelope; TabletCloud GET uses Bearer only.
  const authorizationReference = process.env.PDV_LEGAL_AUTHORIZATION_REFERENCE ?? "";
  if (authorizationReference.length < 8 || authorizationReference.length > 250)
    return fail("A conexão aguarda a liberação da autorização do piloto.");
  if (!/^[1-9]\d{0,9}$/.test(code) || apiToken.length < 1 || clientId.length < 1)
    return fail("Preencha os dados de autenticação.");
  try {
    const encrypted = encryptPdvCredentials(scope.organizationId,
      { code, apiToken, clientId }, encryptionKey);
    const { error } = await createAdminClient().from("pdv_legal_connections").upsert({
      organization_id: scope.organizationId,
      credential_ciphertext: encrypted,
      authorization_reference: authorizationReference,
      status: "paused",
      configured_by: scope.userId,
      updated_at: new Date().toISOString(),
    }, { onConflict: "organization_id" });
    if (error) return fail("Não foi possível salvar. Verifique a homologação do ambiente.");
    if (process.env.PDV_LEGAL_DISCOVERY_ENABLED === "true") {
      const integrationUsername = process.env.PDV_LEGAL_INTEGRATION_USERNAME;
      const integrationPassword = process.env.PDV_LEGAL_INTEGRATION_PASSWORD;
      const verifiedTimeZone = process.env.PDV_LEGAL_VERIFIED_TIME_ZONE;
      if (process.env.PDV_LEGAL_API_PROVIDER !== "tabletcloud" || !integrationUsername || !integrationPassword || !verifiedTimeZone)
        return { status: "saved", message: "Acesso salvo e pausado. A validação da conexão aguarda preparação do ambiente." };
      try {
        const admin = createAdminClient();
        const to = new Date(), from = new Date(to.getTime() - 24 * 3600_000);
        const branches = await discoverTabletCloudConnection({
          credentials: { code, apiToken, integrationUsername, integrationPassword }, verifiedTimeZone,
          allowedBranches: getAuthorizedPdvBranches(process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON, scope.organizationId),
          window: { from: from.toISOString(), to: to.toISOString(), recheck: false },
          async reserveRequestSlot() {
            // Shared, distributed quota remains mandatory during configuration, including OAuth.
            await new Promise(resolve => setTimeout(resolve, 1100));
            const { data, error } = await admin.rpc("pdv_legal_try_reserve_read_slot", { p_organization_id: scope.organizationId });
            if (error || data !== true) throw new Error("pdv_rate_limited");
          },
        });
        return { status: "saved", branches, message: branches.length
          ? "Conexão validada. Selecione a filial e o terminal nas câmeras. Sincronização e avisos continuam desativados."
          : "Acesso salvo e pausado. A autenticação funcionou, mas nenhuma filial autorizada foi encontrada nesta conexão." };
      } catch {
        return { status: "saved", message: "Acesso salvo e pausado. Não foi possível validar a conexão agora; confira os dados ou tente novamente após a liberação do ambiente." };
      }
    }
    return { status: "saved", message: "Credenciais protegidas e salvas. Sincronização permanece desativada." };
  } catch {
    return fail("Não foi possível proteger as credenciais neste ambiente.");
  }
}

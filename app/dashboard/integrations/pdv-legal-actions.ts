"use server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { encryptPdvCredentials } from "@/src/pdv-legal/credentials";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";

export type PdvPilotActionState = { status: "idle" | "error" | "saved"; message: string };
export const initialPdvPilotActionState: PdvPilotActionState = { status: "idle", message: "" };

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
  const clientId = String(form.get("clientId") ?? "").trim();
  const authorizationReference = String(form.get("authorizationReference") ?? "").trim();
  if (authorizationReference.length < 8 || authorizationReference.length > 250)
    return fail("Informe a referência da autorização escrita da titular dos dados.");
  if (code.length < 1 || apiToken.length < 1 || clientId.length < 1)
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
    return { status: "saved", message: "Credenciais protegidas e salvas. Sincronização permanece desativada." };
  } catch {
    return fail("Não foi possível proteger as credenciais neste ambiente.");
  }
}

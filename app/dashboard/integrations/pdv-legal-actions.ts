"use server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { encryptPdvCredentials,decryptPdvCredentials,getOfficialPdvCredentials,type PdvCredentials } from "@/src/pdv-legal/credentials";
import { createOfficialPdvSource, officialPdvDays } from "@/src/pdv-legal/official-source";
import { preparePdvAuditStorageRows } from "@/src/pdv-legal/storage-rows";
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
  const provider=String(form.get("provider")??"tabletcloud");
  if(provider!=="official"&&provider!=="tabletcloud")return fail("Provedor inválido.");
  const authorizationReference = process.env.PDV_LEGAL_AUTHORIZATION_REFERENCE ?? "";
  if (authorizationReference.length < 8 || authorizationReference.length > 250)
    return fail("A conexão aguarda a liberação da autorização do piloto.");
  if (!/^[1-9]\d{0,9}$/.test(code) || apiToken.length < 1 || clientId.length < 1)
    return fail("Preencha os dados de autenticação.");
  // Validate before persisting, so a rejected replacement cannot destroy the
  // previously stored credential. Scope remains exactly the existing pilot branch.
  const env = process.env;
  const integrationUsername = env.PDV_LEGAL_INTEGRATION_USERNAME;
  const integrationPassword = env.PDV_LEGAL_INTEGRATION_PASSWORD;
  const verifiedTimeZone = env.PDV_LEGAL_VERIFIED_TIME_ZONE;
  const branchId = env.PDV_LEGAL_PILOT_BRANCH_CODE;
  if (env.PDV_LEGAL_DISCOVERY_ENABLED !== "true" || env.PDV_LEGAL_API_PROVIDER !== "tabletcloud" ||
      env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED !== "true" ||
      env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED !== "true" ||
      !integrationUsername || !integrationPassword || !verifiedTimeZone || !branchId)
    return fail("Validação segura indisponível. As credenciais atuais foram preservadas.");
  const allowedBranches = getAuthorizedPdvBranches(env.PDV_LEGAL_VERIFIED_TERMINALS_JSON, scope.organizationId)
    .filter(branch => branch.code === branchId);
  if (allowedBranches.length !== 1)
    return fail("Filial piloto não autorizada. As credenciais atuais foram preservadas.");
  if(provider==="official"&&code!==branchId)return fail("Informe o código da filial piloto autorizada.");
  try {
    const admin = createAdminClient();
    const existing = await admin.from("pdv_legal_connections")
      .select("id,updated_at,status,credential_ciphertext").eq("organization_id",scope.organizationId).maybeSingle();
    if (existing.error) return fail("Não foi possível consultar a conexão atual.");
    if(existing.data&&existing.data.status!=="paused")return fail("A conexão atual não está autorizada para esta operação.");
    let nextCredentials:PdvCredentials={code,apiToken,clientId};
    if(provider==="official"){
      if(!existing.data?.credential_ciphertext)return fail("A configuração anterior do piloto precisa estar presente.");
      const previous=decryptPdvCredentials(scope.organizationId,existing.data.credential_ciphertext,encryptionKey);
      // Preserve the master credential for legacy/catalog access. The official
      // branch token is a separate encrypted field, never a global override.
      nextCredentials={code:previous.code,apiToken:previous.apiToken,clientId:previous.clientId,
        officialBranchCode:branchId,officialApiToken:apiToken};
    }
    const encrypted=encryptPdvCredentials(scope.organizationId,nextCredentials,encryptionKey);
    let branches: PdvAuthorizedBranch[];
    try {
      const to = new Date(), from = new Date(to.getTime() - 24 * 3600_000);
      const reserveRequestSlot=async()=>{
        for(let attempt=0;attempt<4;attempt++){
          await new Promise(resolve=>setTimeout(resolve,1100));
          const {data,error}=await admin.rpc("pdv_legal_try_reserve_read_slot",{p_organization_id:scope.organizationId});
          if(error)throw new Error("pdv_read_budget_unavailable");
          if(data===true)return;
        }
        throw new Error("pdv_rate_limited");
      };
      const window={from:from.toISOString(),to:to.toISOString(),recheck:false};
      if(provider==="official"){
        const official=getOfficialPdvCredentials(nextCredentials,branchId);
        if(!official)throw new Error("pdv_official_scope_invalid");
        const allowed=allowedBranches[0]!;
        const source=createOfficialPdvSource({
          organizationId:scope.organizationId,authorizedOrganizationId:scope.organizationId,
          branchId,terminalIds:allowed.terminalIds,supplierScopeVerified:true,
          verifiedTimeZone,credentials:official,beforeRequest:async()=>{},reserveRequestSlot,
        });
        const references=[];
        for(const day of officialPdvDays(window,verifiedTimeZone)){
          const page=await source.listDay(day,1);
          references.push(...page.references);
        }
        // A real detail read is required; OAuth alone cannot authorize migration.
        const observed:string[]=[];
        for(const terminalId of allowed.terminalIds){
          const ref=references.find(r=>r.terminalId===terminalId);
          if(!ref)continue;
          const sale=await source.details(ref);
          preparePdvAuditStorageRows(scope.organizationId,sale);
          observed.push(terminalId);
        }
        if(!observed.length)throw new Error("pdv_official_no_sample");
        branches=[{...allowed,terminalIds:observed}];
      }else{
        branches=await discoverTabletCloudConnection({
          credentials:{code,apiToken,integrationUsername,integrationPassword},
          verifiedTimeZone,allowedBranches,window,reserveRequestSlot,
        });
      }
    } catch {
      return fail("A API selecionada não confirmou a leitura das vendas. As credenciais atuais foram preservadas.");
    }
    if (branches.length !== 1 || branches[0]?.code !== branchId)
      return fail("A filial piloto não foi confirmada. As credenciais atuais foram preservadas.");
    const row = {
      organization_id: scope.organizationId,
      credential_ciphertext: encrypted,
      authorization_reference: authorizationReference,
      status: "paused",
      configured_by: scope.userId,
      updated_at: new Date().toISOString(),
    };
    const saved = existing.data
      ? await admin.from("pdv_legal_connections").update(row)
          .eq("id",existing.data.id).eq("organization_id",scope.organizationId)
          .eq("updated_at",existing.data.updated_at).select("id").maybeSingle()
      : await admin.from("pdv_legal_connections").insert(row).select("id").maybeSingle();
    if (saved.error || !saved.data)
      return fail("Acesso validado, mas não salvo. Confira a conexão e tente novamente.");
    return {status:"saved",branches,message:provider==="official"?"API oficial validada na filial piloto. A nova credencial foi protegida; a sincronização usará a API oficial.":"Conexão TabletCloud validada na filial piloto. A sincronização seguirá as autorizações existentes."};
  } catch {
    return fail("Não foi possível validar e proteger as credenciais. A conexão anterior foi preservada.");
  }
}

"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { encryptPdvCredentials } from "@/src/pdv-legal/credentials";
import { createOfficialPdvSource, officialPdvDays } from "@/src/pdv-legal/official-source";
import { preparePdvAuditStorageRows } from "@/src/pdv-legal/storage-rows";
import { requestPdvClientCredentials, readPdvSalesPage } from "@/src/pdv-legal/official-api";

export type OfficialBranchState = { status: "idle" | "error" | "saved"; message: string };

export async function saveOfficialBranchCredential(_previous: OfficialBranchState, form: FormData): Promise<OfficialBranchState> {
  const fail = (message: string): OfficialBranchState => ({ status:"error",message });
  const scope = await getPdvPilotAdminScope();
  const key = process.env.PDV_LEGAL_CREDENTIALS_KEY_B64;
  if (!scope || !key || process.env.PDV_LEGAL_CRON_ENABLED !== "true" ||
      process.env.PDV_LEGAL_SYNC_ENABLED !== "true" || process.env.PDV_LEGAL_MONITORING_ENABLED !== "true")
    return fail("Configuração indisponível para esta conta.");
  const branch = String(form.get("branch") ?? "").trim();
  const token = String(form.get("apiToken") ?? "").trim();
  if (!/^[1-9]\d{0,9}$/.test(branch) || !token || token.length > 400 || /[\u0000-\u001f]/.test(token))
    return fail("Informe o código da filial e o Token API.");
  // Never rotate the legacy primary through the new configuration.
  if (scope.organizationId === process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID &&
      branch === process.env.PDV_LEGAL_PILOT_BRANCH_CODE)
    return fail("Utilize a configuração existente desta filial.");
  const admin = createAdminClient();
  const org = scope.organizationId;
  try {
    const [config, connection, budget] = await Promise.all([
      admin.from("pdv_legal_official_branches")
        .select("site_id,terminal_ids,verified_time_zone,status,updated_at,target_camera_id,target_zone_id")
        .eq("organization_id",org).eq("branch_code",branch).maybeSingle(),
      admin.from("pdv_legal_connections").select("id,status").eq("organization_id",org).maybeSingle(),
      admin.from("pdv_legal_read_budgets").select("enabled").eq("organization_id",org).maybeSingle(),
    ]);
    if (config.error || connection.error || budget.error || !config.data ||
        !["approved","enabled","paused"].includes(config.data.status) ||
        (connection.data && connection.data.status !== "paused") || budget.data?.enabled !== true)
      return fail("Esta filial ainda precisa ser autorizada pela MonitorIA.");
    const approved = config.data;
    let terminals: string[] = approved.terminal_ids;
    if (!Array.isArray(terminals) || terminals.length > 20 ||
        terminals.some(id=>typeof id!=="string" || !/^[A-F0-9]{12}$/.test(id)) ||
        new Set(terminals).size !== terminals.length)
      return fail("Terminais autorizados inválidos.");
    const discoverSingle = terminals.length===0 && approved.status==="approved" &&
      !!approved.target_camera_id && !!approved.target_zone_id;
    if(!terminals.length&&!discoverSingle)return fail("A filial ainda não possui um caixa autorizado.");
    if(terminals.length&&!connection.data)return fail("Conexão anterior indisponível.");
    const [bindings, cameras] = await Promise.all([
      admin.from("pdv_legal_camera_bindings").select("terminal_id,camera_id,zone_id")
        .eq("organization_id",org).eq("branch_code",branch).eq("status","draft").limit(41),
      admin.from("cameras").select("id,pairing_status")
        .eq("organization_id",org).eq("site_id",approved.site_id).limit(41),
    ]);
    if(bindings.error || cameras.error || !bindings.data || !cameras.data ||
       bindings.data.length>40 || cameras.data.length>40 ||
       (discoverSingle && (bindings.data.length!==0 || !cameras.data.some(c=>c.id===approved.target_camera_id&&c.pairing_status==="paired"))) ||
       !terminals.every(id=>{
        const matches=bindings.data!.filter(b=>b.terminal_id===id);
        return matches.length===1 && cameras.data!.some(c=>c.id===matches[0]!.camera_id && c.pairing_status==="paired");
       })) return fail("Confira o vínculo de cada terminal com a câmera do local.");
    const reserve = async () => {
      for(let attempt=0;attempt<4;attempt++){
        const r=await admin.rpc("pdv_legal_try_reserve_official_validation_slot",{p_org:org,p_branch:branch,p_expected_updated_at:approved.updated_at});
        if(r.error)throw new Error("pdv_budget_unavailable");
        if(r.data===true)return;
        await new Promise(resolve=>setTimeout(resolve,1100));
      }
      throw new Error("pdv_rate_limited");
    };
    const to=new Date(),from=new Date(to.getTime()-24*3600_000);
    const days=officialPdvDays({from:from.toISOString(),to:to.toISOString(),recheck:false},approved.verified_time_zone);
    if(discoverSingle){
      const scopedFetch:typeof fetch=async(url,init)=>{await reserve();return fetch(url,init);};
      const grant=await requestPdvClientCredentials({code:branch,apiToken:token},scopedFetch);
      const seen=new Set<string>();
      for(const day of days){
        for(let page=1;page<=3;page++){
          const result=await readPdvSalesPage({accessToken:grant.accessToken,clientId:branch},day,branch,page,scopedFetch);
          for(const sale of result.references)seen.add(sale.terminalId);
          if(seen.size>1)return fail("Mais de um caixa encontrado. Solicite a vinculação individual dos terminais.");
          if(result.nextPage===null)break;
          if(page===3)return fail("A amostra é extensa. Solicite a confirmação dos terminais.");
        }
      }
      if(seen.size!==1||![...seen].every(id=>/^[A-F0-9]{12}$/.test(id)))
        return fail("Nenhum caixa inequívoco foi identificado nas últimas 24 horas.");
      terminals=[...seen];
    }
    const source=createOfficialPdvSource({
      organizationId:org,authorizedOrganizationId:org,branchId:branch,
      terminalIds:terminals,supplierScopeVerified:true,verifiedTimeZone:approved.verified_time_zone,
      credentials:{code:branch,clientId:branch,apiToken:token},
      beforeRequest:async()=>{
        const current=await admin.from("pdv_legal_official_branches").select("branch_code")
          .eq("organization_id",org).eq("branch_code",branch).eq("updated_at",approved.updated_at)
          .eq("status",approved.status).maybeSingle();
        if(current.error||!current.data)throw new Error("pdv_authorization_changed");
      },reserveRequestSlot:reserve,
    });
    const observed=new Set<string>();
    for(const day of days){
      // Bounded validation, not an unbounded historical import.
      for(let page=1;page<=3 && observed.size<terminals.length;page++){
        const batch=await source.listDay(day,page);
        for(const ref of batch.references){
          if(observed.has(ref.terminalId))continue;
          const detail=await source.details(ref);
          preparePdvAuditStorageRows(org,detail);
          observed.add(ref.terminalId);
        }
        if(batch.nextPage===null)break;
      }
      if(observed.size===terminals.length)break;
    }
    if(!terminals.every(id=>observed.has(id)))return fail("A API não confirmou uma venda de cada terminal autorizado nas últimas 24 horas. A configuração anterior foi preservada.");
    const ciphertext=encryptPdvCredentials(org,{code:branch,clientId:branch,apiToken:token},key);
    const saved=await admin.rpc("activate_pdv_official_branch",{
      p_org:org,p_branch:branch,p_expected_updated_at:approved.updated_at,p_actor:scope.userId,
      p_terminal_ids:terminals,p_ciphertext:ciphertext,
    });
    if(saved.error||saved.data!==true)return fail("Acesso validado, mas o vínculo ou a autorização mudou. Confira a configuração e tente novamente.");
    revalidatePath("/dashboard/integrations");
    return {status:"saved",message:"Filial validada. A coleta fiscal foi autorizada; acompanhe as próximas vendas."};
  } catch {
    return fail("Não foi possível confirmar a API ou proteger a credencial. A configuração anterior foi preservada.");
  }
}

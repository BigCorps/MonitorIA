import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { PdvOfficialBranchForm } from "./pdv-official-branch-form";
import styles from "./integration-request.module.css";

export async function PdvOfficialBranchCard({organizationId,userId}:{organizationId:string;userId:string}) {
  if(!process.env.PDV_LEGAL_CREDENTIALS_KEY_B64)return null;
  const scope=await getPdvPilotAdminScope();
  if(!scope||scope.organizationId!==organizationId||scope.userId!==userId)return null;
  const admin=createAdminClient();
  const [branches,sites]=await Promise.all([
    admin.from("pdv_legal_official_branches")
      .select("branch_code,site_id,status,terminal_ids")
      .eq("organization_id",organizationId).order("branch_code").limit(100),
    admin.from("sites").select("id,name").eq("organization_id",organizationId).limit(100),
  ]);
  if(branches.error||sites.error||!branches.data||!sites.data)return null;
  const names=new Map(sites.data.map(s=>[String(s.id),String(s.name)]));
  const options=branches.data.filter(b=>names.has(b.site_id)).map(b=>({
    code:String(b.branch_code),siteName:names.get(b.site_id)!,
    status:String(b.status),terminalCount:Array.isArray(b.terminal_ids)?b.terminal_ids.length:0,
  }));
  if(!options.length)return null;
  return <section className={styles.pdvPilot} aria-labelledby="pdv-official-branches-heading">
    <div className={styles.pdvPilotHead}>
      <div className={styles.pdvPilotIcon} aria-hidden="true">▣</div>
      <div><small>PDV LEGAL · LOCAIS AUTORIZADOS</small><h2 id="pdv-official-branches-heading">Integração por filial</h2></div>
    </div>
    {options.map(b=><p key={b.code}><strong>{b.siteName}</strong> · Filial {b.code} · {b.terminalCount} terminal(is) · {b.status==="enabled"?"Credencial validada":b.status==="paused"?"Pausada":"Aguardando validação"}</p>)}
    <PdvOfficialBranchForm branches={options}/>
    <p className={styles.pdvPilotNote}>A coleta de vendas e a disponibilidade de vídeos são verificadas separadamente.</p>
  </section>;
}

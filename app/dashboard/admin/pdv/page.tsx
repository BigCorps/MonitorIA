import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { AdminShell, RelativeTime } from "../admin-shell";
import styles from "../admin.module.css";
import { setPdvPaused } from "./actions";

export const dynamic="force-dynamic";
export const metadata={title:"Integrações de vendas | Admin MonitorIA"};
const messages:Record<string,string>={
  saved:"Alteração registrada. O computador receberá a configuração no próximo contato.",
  conflict:"Não foi possível alterar. Atualize a página e confira a configuração.",
  invalid:"Solicitação inválida.",disabled:"Piloto desativado.",unavailable:"Integração indisponível.",
};

export default async function Page({searchParams}:{searchParams:Promise<{result?:string}>}) {
  const user=await requireInternalOperator();
  const query=await searchParams;
  const enabled=process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED==="true";
  const result=enabled?await createAdminClient().from("agent_pdv_modules")
    .select("id,organization_id,site_id,provider,branch_code,enabled,paused,revision,updated_at")
    .order("updated_at",{ascending:false}).limit(100):null;
  return <AdminShell admin={{email:user.email}} active="operations"
    eyebrow="OPERAÇÃO · PILOTO" title="Integrações de vendas"
    description="Gerencie os módulos de vendas vinculados às instalações autorizadas.">
    <section className={styles.panel}>
      <div className={styles.panelHeader}><div><h2>Instalações PDV</h2>
        <p>A configuração ativa não comprova que o computador está online ou que as vendas estão sendo recebidas.</p></div></div>
      {query.result&&messages[query.result]&&<p role="status">{messages[query.result]}</p>}
      {!enabled?<p>O piloto está desativado. Nenhuma consulta a integrações foi realizada.</p>:
       result?.error?<p>Não foi possível carregar as integrações.</p>:
       !result?.data?.length?<p>Nenhuma instalação autorizada encontrada.</p>:
       <div className={styles.tableWrap}><table className={styles.table}>
         <thead><tr><th>Instalação / local</th><th>Sistema</th><th>Configuração</th><th>Atualização</th><th>Ação</th></tr></thead>
         <tbody>{result.data.map(m=><tr key={m.id}>
           <td><strong>{m.id}</strong><small>Local: {m.site_id}</small></td>
           <td>{m.provider==="syndata"?"Syndata":m.provider}<small>Loja: {m.branch_code}</small></td>
           <td>{!m.enabled?"Desabilitada":m.paused?"Pausada":"Autorizada"}<small>Revisão {m.revision}</small></td>
           <td><RelativeTime value={m.updated_at}/></td>
           <td>{m.enabled&&<form action={setPdvPaused}>
             <input type="hidden" name="moduleId" value={m.id}/>
             <input type="hidden" name="revision" value={m.revision}/>
             <input type="hidden" name="operation" value={m.paused?"resume":"pause"}/>
             <button type="submit">{m.paused?"Retomar":"Pausar"}</button>
           </form>}</td>
         </tr>)}</tbody>
       </table></div>}
    </section>
  </AdminShell>;
}

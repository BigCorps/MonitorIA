import Link from "next/link";
import {requireInternalOperator} from "@/src/lib/internal-operator";
import {loadOperationalCostData,normalizeOperationalCostQuery} from "@/src/lib/operational-cost-data";
import {AdminShell,AdminMetric} from "../../admin-shell";
import styles from "../../admin.module.css";
import {CameraCosts,VercelCostReview} from "./cost-review";
import {money,number,timestamp} from "./cost-format";

export const metadata={title:"Custos operacionais | Admin MonitorIA"};
export const dynamic="force-dynamic";
type Props={searchParams:Promise<{organization?:string;month?:string;page?:string}>};
const href="/dashboard/admin/ai/operational-costs";
export default async function OperationalCostsPage({searchParams}:Props){
  const user=await requireInternalOperator();
  const input=normalizeOperationalCostQuery(await searchParams);
  let data;
  try { data=await loadOperationalCostData(input); } catch {
    return <AdminShell admin={{email:user.email}} active="ai" eyebrow="IA & CUSTOS · BIGCORPS" title="Custos operacionais" description="Consumo por cliente e câmera.">
      <p className={styles.notice} role="status">Não foi possível consultar os indicadores agora. Nenhum valor foi tratado como zero. <Link href={href}>Tentar novamente</Link></p>
    </AdminShell>;
  }
  const detail=data.detail;
  const pageHref=(p:number)=>href+"?"+new URLSearchParams({organization:input.organization,month:input.month,page:String(p)});
  return <AdminShell admin={{email:user.email}} active="ai" eyebrow="IA & CUSTOS · BIGCORPS" title="Custos operacionais" description="Acompanhe o consumo registrado por cliente e câmera. Estimativas e rateios são separados das cobranças dos provedores.">
    <section className={styles.panel}>
      <div className={styles.panelHeader}><div><h2>Organização e período</h2><p>IA usa o mês UTC do rollup existente. Storage sempre mostra o inventário atual, inclusive ao escolher mês anterior.</p></div><Link prefetch={false} href="/dashboard/operations/ai">Controle de IA →</Link></div>
      <form method="get" action={href} className={styles.formGrid}>
        <label>Organização<select name="organization" defaultValue={detail?input.organization:""} required><option value="">Selecione uma organização</option>{data.choices.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label>Mês<input type="month" name="month" defaultValue={input.month} max={new Date().toISOString().slice(0,7)} required /></label>
        <button type="submit">Consultar</button>
      </form>
      {data.orgsTruncated?<p className={styles.notice}>Lista inicial limitada a 500 organizações.</p>:null}
      {input.organization&&!detail?<p className={styles.notice}>Organização não encontrada.</p>:null}
    </section>
    {detail?<div style={{marginTop:18}}>
      <section className={styles.metricsGrid} aria-label="Estimativas mensais da organização">
        <AdminMetric title="IA total estimada" value={money(detail.summary.estimatedAiUsd)} subtitle={detail.summary.updatedAt?"Rollup "+timestamp(detail.summary.updatedAt):"Não registrado"} emphasized/>
        <AdminMetric title="IA produção" value={money(detail.summary.productionAiUsd)}/>
        <AdminMetric title="IA experimental" value={money(detail.summary.experimentalAiUsd)}/>
        <AdminMetric title="Chamadas de modelo" value={number(detail.summary.modelCalls)}/>
        <AdminMetric title="Acontecimentos" value={number(detail.summary.events)}/>
        <AdminMetric title="Câmeras com jobs no mês" value={number(detail.summary.activeCameras)}/>
      </section>
      <p className={styles.updatedAt}>Inventário consultado em {timestamp(detail.inventoryAt)} · {detail.organizationName} · página {input.page}</p>
      <CameraCosts key={input.organization+":"+input.month} cameras={detail.cameras} month={input.month} aiEstimate={detail.summary.estimatedAiUsd}/>
      <nav className={styles.formGrid} aria-label="Paginação de câmeras">
        {input.page>1?<Link href={pageHref(input.page-1)} prefetch={false}>← Página anterior</Link>:null}
        {detail.hasNext?<Link href={pageHref(input.page+1)} prefetch={false}>Próxima página →</Link>:null}
      </nav>
    </div>:<p className={styles.notice}>Selecione uma organização para consultar os dados, sem carregar todo o histórico ou os vídeos da plataforma.</p>}
    <VercelCostReview/>
    <section className={styles.panel} style={{marginTop:18}}>
      <div className={styles.panelHeader}><div><h2>Disponibilidade das fontes</h2><p>Os itens sem integração de cobrança permanecem indisponíveis, nunca tratados como zero.</p></div></div>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Fonte</th><th>Origem</th><th>Limitação</th></tr></thead><tbody>
        <tr><td>IA por cliente e câmera</td><td>Rollups internos mensais</td><td>Estimativa de custo registrado, não fatura completa</td></tr>
        <tr><td>Storage por câmera</td><td>Inventário de retenção existente</td><td>Metadados atuais por classe; sem byte-horas ou fatura de Storage</td></tr>
        <tr><td>Vercel: transferência, CPU, memória, funções e builds</td><td>Exportação FOCUS local</td><td>Sem atribuição automática por cliente/câmera</td></tr>
        <tr><td>Supabase: egress e custos</td><td>Não integrado</td><td>Não confundir bytes armazenados com transferência</td></tr>
        <tr><td>VMs: CPU, RAM, disco, rede e custo</td><td>Não integrado</td><td>Sem série histórica consolidada</td></tr>
        <tr><td>GitHub Actions</td><td>Não integrado</td><td>Sem conciliação automática da fatura</td></tr>
      </tbody></table></div>
    </section>
  </AdminShell>;
}

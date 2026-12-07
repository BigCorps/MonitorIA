import { commercialPreviewEnabled } from "@/src/billing/commercial-preview-gates";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { commercialCostMonth } from "@/src/billing/commercial-cost-readiness";
import { loadCommercialCostReadiness } from "@/src/lib/commercial-cost-readiness-data";
import { AdminMetric, AdminShell } from "../../admin-shell";
import styles from "../../admin.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Preparação comercial | Admin MonitorIA", robots: { index: false, follow: false } };

const usd = (value: number | null) => value === null ? "Indisponível" : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(value);
const brl = (value: number | null) => value === null ? "Indisponível" : new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value / 100);
const integer = (value: number) => value.toLocaleString("pt-BR");

export default async function CommercialReadiness({ searchParams }: { searchParams: Promise<Record<string,string|string[]|undefined>> }) {
  if (!commercialPreviewEnabled()) notFound();
  const user = await requireInternalOperator();
  const raw = (await searchParams).month;
  const month = commercialCostMonth(typeof raw === "string" && /^\d{4}-\d{2}$/.test(raw) ? raw + "-01" : raw);
  const data = await loadCommercialCostReadiness(month).catch(() => null);
  return <AdminShell admin={{ email: user.email }} active="ai" eyebrow="PREPARAÇÃO COMERCIAL · BIGCORPS"
    title="Custos e preparação de margem"
    description="Base de consumo por câmera para decisões comerciais futuras. Não define preços, tetos ou novas regras de cobrança.">
    <section className={styles.panel}>
      <div className={styles.panelHeader}><div><span>PERÍODO</span><h2>Consumo registrado</h2>
        <p>Competência dos relatórios de IA existentes. Valores estimados, não faturas dos provedores.</p></div><Link href="/dashboard/admin/ai">Voltar para IA & custos</Link></div>
      <form method="get"><label>Mês <input name="month" type="month" defaultValue={month.slice(0,7)} max={commercialCostMonth(undefined).slice(0,7)} required /></label>{" "}
        <button type="submit">Consultar</button></form>
    </section>
    {!data ? <section className={styles.panel}><p role="status">Não foi possível confirmar todos os registros deste período. Nenhum total parcial será apresentado como completo.</p></section> : <>
      <section className={styles.metricsGrid}>
        <AdminMetric title="Câmeras no relatório" value={integer(data.summary.cameras)} subtitle="não representa toda a base instalada" />
        <AdminMetric title="IA de produção estimada" value={usd(data.summary.estimatedProductionUsd)} subtitle={data.summary.observedCameras + " câmeras com custo registrado"} emphasized />
        <AdminMetric title="Experimentos" value={usd(data.summary.estimatedExperimentalUsd)} subtitle="fora da operação regular" />
        <AdminMetric title="Chamadas de modelo registradas" value={integer(data.summary.calls)} subtitle="não equivale a chamadas Luna" />
        <AdminMetric title="Projeção de IA em 30 dias" value={brl(data.summary.projectedCents)} subtitle={data.summary.projectedCameras + " de " + data.summary.cameras + " câmeras com projeção"} />
        <AdminMetric title="Receita atribuída" value={data.summary.camerasWithAttributedReceipts + " câmeras"} subtitle="atribuição positiva no relatório; não é faturamento total" />
      </section>
      <section className={styles.panel}><div className={styles.panelHeader}><div><span>BASE PARA DECISÃO</span><h2>O que falta para calcular a margem</h2></div></div>
        <p>Margem completa: indisponível. Faltam conciliação das receitas e estornos, infraestrutura local e Cloud, armazenamento, comunicação, impostos, taxas, suporte e comissões efetivas. A ausência de atribuição não significa ausência de receita.</p>
        <p>Redução efetiva do Luna: ainda não medida neste relatório. As chamadas e custos acima podem incluir outros motores. A telemetria do Inference deverá distinguir processamento local, consolidação, complementos e chamadas efetivas por motor e motivo.</p>
        <p>{data.summary.qualityWarnings ? data.summary.qualityWarnings + " câmera(s) com indicação de qualidade de dados não saudável." : "Sem indicação de qualidade não saudável nos registros retornados."}</p>
        <Link href="/dashboard/admin/finance">Consultar o financeiro vigente →</Link>
      </section>
      <section className={styles.panel}><div className={styles.panelHeader}><div><span>CÂMERAS</span><h2>Consumo e projeção por câmera</h2><p>Projeção de 30 dias apenas quando disponível; não é custo de contrato futuro.</p></div></div>
        {!data.rows.length ? <p>Nenhum registro disponível neste período.</p> : <div className={styles.tableWrap}><table className={styles.table}>
          <thead><tr><th>Organização / câmera</th><th>Chamadas</th><th>IA estimada (USD)</th><th>Projeção 30d (BRL)</th><th>Horas de observação</th><th>Receita atribuída</th></tr></thead>
          <tbody>{data.rows.map(row => <tr key={row.camera_id}><td><strong>{row.camera_name}</strong><small>{row.organization_name}</small></td>
            <td>{integer(row.total_model_calls)}</td><td>{usd(row.production_ai_cost_usd)}</td><td>{brl(row.projected_30d_ai_cost_brl_cents)}</td>
            <td>{row.observation_hours.toLocaleString("pt-BR",{maximumFractionDigits:1})}</td>
            <td>{(row.actual_paid_revenue_cents ?? 0) > 0 ? brl(row.actual_paid_revenue_cents) : "Sem atribuição positiva"}</td></tr>)}</tbody>
        </table></div>}
      </section>
    </>}
  </AdminShell>;
}

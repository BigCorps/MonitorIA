import { partnerPreviewEnabled } from "@/src/billing/commercial-preview-gates";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { formatBrl } from "@/src/billing/pricing";
import { getPartnerOwner, partnerDashboard, partnerPreviewForOrganization } from "@/src/partners/monitoria-partner";
import { DashboardSidebar } from "../dashboard-sidebar";
import styles from "./indicacao.module.css";
import { PartnerLinkCopy } from "./partner-link-copy";

export const dynamic = "force-dynamic";
export const metadata = { title: "Indicação", robots: { index: false, follow: false } };
const time = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "America/Sao_Paulo" });
const labels = { pending: "Pendente", available: "Disponível", paid: "Paga", reversed: "Estornada" };

export default async function PartnerPage() {
  if (!partnerPreviewEnabled()) notFound();
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!await partnerPreviewForOrganization(organization?.id)) notFound();
  const [data, owner] = await Promise.all([partnerDashboard(user).catch(() => undefined), getPartnerOwner()]);
  return <main className="dashboard-shell">
    <DashboardSidebar organizationName={organization?.name ?? "MonitorIA"} userEmail={user.email} active="referrals" />
    <section className={`dashboard-content ${styles.page}`}>
      <header><h1>Indicação</h1><p>Indique a MonitorIA e acompanhe suas parcerias.</p>{owner && <Link href="/dashboard/indicacao/administrar" className="panel-secondary-action">Administrar parceiros</Link>}</header>
      {data === undefined ? <p role="status">O programa de indicação está temporariamente indisponível.</p> : data === null ?
        <section className={styles.panel}>
          <h2>Indique a MonitorIA e amplie sua oferta</h2>
          <p>Conquiste renda recorrente pelas indicações elegíveis. Ao realizar uma instalação guiada como parceiro autorizado, você recebe integralmente o valor contratado pelo serviço.</p>
          <Link href="/contato" className="panel-secondary-action">Solicitar parceria</Link>
        </section> :
        <>
          <section className={styles.panel}>
            <h2>Seu link de indicação</h2>
            <PartnerLinkCopy url={`https://monitoria.cam/p/${data.slug}`} />
            <dl className={styles.comparison}>
              <div><dt>Cadastros atribuídos</dt><dd>{data.referred}</dd></div>
              <div><dt>Clientes em teste</dt><dd>{data.trial ?? "Não sincronizado"}</dd></div>
              <div><dt>Clientes pagantes</dt><dd>{data.paidCustomers ?? "Não sincronizado"}</dd></div>
              <div><dt>Câmeras contratadas</dt><dd>{data.contractedCameras ?? "Não sincronizado"}</dd></div>
              <div><dt>Comissão vigente</dt><dd>{data.commissionBasisPoints === null ? "Em negociação" : `${data.commissionBasisPoints / 100}%`}</dd></div>
            </dl>
          </section>
          <section className={styles.panel}>
            <h2>Comissões</h2>
            <p>As comissões correspondem aos recebimentos elegíveis confirmados. Estornos podem gerar ajustes no saldo.</p>
            {!data.payments.length && <p>Nenhum recebimento registrado.</p>}
            <dl className={styles.comparison}>
              <div><dt>Pendentes</dt><dd>{formatBrl(data.balances.pending)}</dd></div>
              <div><dt>Disponíveis</dt><dd>{formatBrl(data.balances.available)}</dd></div>
              <div><dt>Pagas</dt><dd>{formatBrl(data.balances.paid)}</dd></div>
              <div><dt>Ajustes por estornos</dt><dd>{formatBrl(data.balances.refundDebits)}</dd></div>
            </dl>
            {data.payments.map((payment, index) => <p key={index}>{time.format(new Date(payment.receivedAt))} · {payment.type === "recurring" ? "Mensalidade" : "Instalação guiada"} · {labels[payment.status]} · {formatBrl(payment.amountCents)}{payment.refundDebitCents > 0 && ` · ajuste de ${formatBrl(payment.refundDebitCents)}`}</p>)}
          </section>
          <section className={styles.panel}><h2>Histórico de negociação</h2>
            {data.agreements.length ? data.agreements.map((entry) => <p key={entry.agreedAt}>{time.format(new Date(entry.effectiveAt))} · {entry.basisPoints / 100}%</p>) : <p>Nenhuma condição registrada.</p>}
            <Link href="/recursos">Materiais da MonitorIA</Link>{" · "}<Link href="/contato">Orientação de instalação</Link>
          </section>
        </>}
    </section>
  </main>;
}

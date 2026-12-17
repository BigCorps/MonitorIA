import Link from "next/link";
import { notFound } from "next/navigation";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { formatBrl } from "@/src/billing/pricing";
import { getPartnerApplication, partnerDashboard, ensureCustomerPartner, customerPartnerProgress } from "@/src/partners/monitoria-partner";
import { referralsEnabled, referralWritesEnabled, referralAttributionEnabled, referralRoleAllowed, referralSelfServiceEnabled, referralContactEnabled } from "@/src/partners/partner-gate";
import { DashboardSidebar } from "../dashboard-sidebar";
import { requestPartnerApplication, submitReferralContact } from "./actions";
import styles from "./indicacao.module.css";
import { PartnerLinkCopy } from "./partner-link-copy";

export const dynamic = "force-dynamic";
export const metadata = { title: "Indicações", robots: { index: false, follow: false } };
const time = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "America/Sao_Paulo" });
const referralLabels = { referred: "Cadastro atribuído", qualified: "Qualificado", converted: "Convertido", cancelled: "Cancelado" };
const labels = { pending: "Pendente", available: "Disponível", paid: "Paga", reversed: "Estornada" };
const percent = (basis: number) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(basis / 100) + "%";

export default async function PartnerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!referralsEnabled()) notFound();
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization || !referralRoleAllowed(organization.role)) notFound();
  const params = await searchParams;
  let [data, application] = await Promise.all([
    partnerDashboard(user,organization.id).catch(() => undefined), getPartnerApplication(user.id,organization.id).catch(() => undefined),
  ]);

  const automatic = referralSelfServiceEnabled();
  // No manual request or browser-provided membership ID. The Hub verifies and
  // serializes enrollment, preserving declined/revoked and existing relationships.
  if (automatic && data === null && application !== undefined && organization.role === "owner") {
    if (await ensureCustomerPartner(user.id, organization.id).catch(() => false)) {
      [data, application] = await Promise.all([
        partnerDashboard(user, organization.id).catch(() => undefined),
        getPartnerApplication(user.id, organization.id).catch(() => undefined),
      ]);
    }
  }
  const progress = data && automatic ? await customerPartnerProgress(user.id, organization.id).catch(() => null) : null;
  return <main className={`dashboard-shell ${styles.shell}`}>
    <DashboardSidebar organizationName={organization.name} userEmail={user.email} active="referrals" />
    <section className={`dashboard-content ${styles.page}`}>
      <header className="dashboard-header"><div><h1>Indicações</h1><p>Indique a MonitorIA e ganhe com novos clientes.</p></div></header>
      {automatic && (!data || progress) && <section className={`${styles.panel} ${styles.hero}`}>
        <h2>Ganhe de 5% a 20% por indicação</h2>
        <strong>{progress ? percent(progress.nextBasisPoints) : "5%"}</strong>
        <p>Comissão da próxima indicação convertida. O percentual de cada indicação é definido na conversão, após confirmação do pagamento elegível.</p>
        <div className={styles.tiers}>{[[5,"1ª indicação"],[10,"2ª indicação"],[15,"3ª indicação"],[20,"4ª em diante"]].map(([rate,label])=><div key={rate}><b>{rate}%</b><span>{label}</span></div>)}</div>
        <p className={styles.disclosure}>A participação e o link são gratuitos. Conversões e comissões dependem da validação dos recebimentos; repasses ainda não estão habilitados.</p>
      </section>}
      {params.contato === "1" && <p className={styles.notice} role="status">Indicação registrada! Nossa equipe entrará em contato com a pessoa indicada.</p>}
      {params.erro === "contato" && <p className={styles.notice} role="alert">Não conseguimos registrar esta indicação. Confira os contatos e tente novamente.</p>}
      {params.erro === "solicitacao" && <p className={styles.notice} role="status">Não foi possível enviar a solicitação. Tente novamente mais tarde.</p>}
      {data === undefined || application === undefined ? <section className={styles.panel} role="status">
        <h2>Programa temporariamente indisponível</h2><p>Não conseguimos consultar as informações da sua parceria. Tente novamente mais tarde.</p>
      </section> : data === null ?
        automatic ? <section className={styles.panel}><h2>Seu link de indicação</h2><p>Não foi possível disponibilizar seu link agora. Caso tenha uma solicitação anterior recusada ou não seja proprietário desta empresa, fale com a equipe.</p><Link href="/contato" className="panel-secondary-action">Falar com a equipe</Link></section> :
        <section className={styles.panel}>
          <h2>Seja parceiro da MonitorIA</h2>
          <p>Apresente a MonitorIA a outras empresas e receba comissões sobre os recebimentos elegíveis, conforme a condição individual aprovada.</p>
          <div className={styles.benefits}>
            <article><h3>Renda recorrente</h3><p>Acompanhe as indicações convertidas e as comissões confirmadas.</p></article>
            <article><h3>Instalação guiada</h3><p>A condição prevista é 100% do valor da instalação guiada realizada pelo parceiro autorizado, após comprovação e confirmação do recebimento. A apuração dessa comissão ainda não está habilitada.</p></article>
            <article><h3>Link exclusivo</h3><p>Compartilhe seu link e acompanhe as indicações pelo painel após a aprovação.</p></article>
          </div>
          {application?.status === "pending" ? <p className={styles.notice} role="status">Solicitação em análise desde {time.format(new Date(application.requested_at))}. A equipe entrará em contato.</p> :
            application?.status === "approved" ? <p className={styles.notice} role="status">Sua parceria está aprovada, mas o vínculo não está ativo. Entre em contato com a equipe.</p> :
            application?.status === "declined" ? <p className={styles.notice} role="status">Sua solicitação não foi aprovada. Fale com a equipe se precisar de orientação.</p> :
            referralWritesEnabled() ? <form action={requestPartnerApplication}>
              <p className={styles.disclosure}>Ao solicitar, seu e-mail confirmado e a identificação da empresa serão compartilhados com a equipe de parcerias da BigCorps para avaliação.</p>
              <button type="submit" className="panel-primary-action">Quero ser parceiro</button>
            </form> : <p className={styles.notice}>Novas solicitações estão temporariamente indisponíveis.</p>}
        </section> :
        <>
          <section className={styles.panel}>
            <div className={styles.panelHeader}><div><h2>Seu link de indicação</h2><p>Compartilhe com empresas interessadas na MonitorIA.</p></div><span className={styles.status}>Parceria ativa</span></div>
            {referralAttributionEnabled() ? <PartnerLinkCopy path={`/p/${data.slug}`} production={process.env.VERCEL_ENV === "production"} /> :
              <p className={styles.notice}>O compartilhamento do link ainda não foi liberado.</p>}
            <dl className={styles.metrics}>
              <div><dt>Cadastros atribuídos</dt><dd>{data.referred}</dd></div>
              <div><dt>Clientes em teste ativo</dt><dd>{data.trial ?? "—"}</dd></div>
              <div><dt>Clientes com período pago vigente</dt><dd>{data.paidCustomers ?? "—"}</dd></div>
              <div><dt>Câmeras com contratação vigente</dt><dd>{data.contractedCameras ?? "—"}</dd></div>
              <div><dt>{progress ? "Próxima comissão" : "Comissão vigente"}</dt><dd>{progress ? percent(progress.nextBasisPoints) + " na próxima indicação" : data.commissionBasisPoints === null ? "Em negociação" : percent(data.commissionBasisPoints)}</dd></div>
            </dl>
            {(data.trial === null || data.paidCustomers === null || data.contractedCameras === null) && <p className={styles.disclosure}>Indicadores sem fonte confirmada aparecem como —. Os totais refletem períodos atualmente vigentes.</p>}
          </section>
          <section className={styles.panel}>
            <h2>Indicações recentes</h2>
            {data.referrals.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Data do cadastro</th><th>Situação</th></tr></thead><tbody>
              {data.referrals.map((referral, index) => <tr key={index}><td>{time.format(new Date(referral.referredAt))}</td><td>{referralLabels[referral.status]}</td></tr>)}
            </tbody></table></div> : <p className={styles.empty}>Nenhuma indicação registrada até o momento.</p>}
          </section>
          <section className={styles.panel}>
            <h2>Comissões registradas</h2>
            <p>Somente recebimentos elegíveis já conferidos e registrados. Valores em aberto podem sofrer ajuste por estorno. Não é uma solicitação de saque.</p>
            <dl className={styles.metrics}>
              <div><dt>Pendentes</dt><dd>{formatBrl(data.balances.pending)}</dd></div>
              <div><dt>Disponíveis</dt><dd>{formatBrl(data.balances.available)}</dd></div>
              <div><dt>Pagas</dt><dd>{formatBrl(data.balances.paid)}</dd></div>
              <div><dt>Ajustes por estornos</dt><dd>{formatBrl(data.balances.refundDebits)}</dd></div>
            </dl>
            {data.payments.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Data</th><th>Origem</th><th>Situação</th><th>Comissão</th></tr></thead>
              <tbody>{data.payments.map((payment, index) => <tr key={index}><td>{time.format(new Date(payment.receivedAt))}</td><td>{payment.type === "recurring" ? "Mensalidade" : "Instalação guiada"}</td><td>{labels[payment.status]}</td><td>{formatBrl(payment.amountCents)}{payment.refundDebitCents > 0 && <small>Ajuste: {formatBrl(payment.refundDebitCents)}</small>}</td></tr>)}</tbody>
            </table></div> : <p className={styles.empty}>Nenhuma comissão registrada até o momento.</p>}
          </section>
          <section className={styles.panel}><h2>Histórico de condições</h2>
            {data.agreements.length ? <ul className={styles.history}>{data.agreements.map((entry) => <li key={entry.effectiveAt}>{time.format(new Date(entry.effectiveAt))} · {percent(entry.basisPoints)}</li>)}</ul> : <p>Nenhuma condição registrada.</p>}
            <Link href="/contato" className="panel-secondary-action">Falar com a equipe</Link>
          </section>
        </>}
      {referralContactEnabled() && <section className={styles.panel}>
        <h2>Indique uma pessoa</h2><p>Informe o contato de alguém que pode se interessar pela MonitorIA. Nossa equipe fará o atendimento.</p>
        <form action={submitReferralContact} className={styles.form}>
          <input type="hidden" name="organization" value={organization.id}/>
          <input type="hidden" name="account" value={user.id}/>
          <label>E-mail da pessoa indicada<input required name="email" type="email" maxLength={254} placeholder="nome@empresa.com" autoComplete="off"/></label>
          <label>Telefone ou WhatsApp<input required name="phone" type="tel" inputMode="tel" maxLength={24} placeholder="(11) 99999-9999" autoComplete="off"/></label>
          <label className={styles.consent}><input required name="consent" type="checkbox" value="yes"/> A pessoa indicada autorizou o compartilhamento destes dados para contato sobre a MonitorIA.</label>
          <div className={styles.formActions}><button type="submit" className="panel-primary-action">Enviar indicação</button></div>
        </form>
      </section>}
    </section>
  </main>;
}

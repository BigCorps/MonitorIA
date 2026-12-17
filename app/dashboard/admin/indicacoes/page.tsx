import { notFound } from "next/navigation";
import { getPartnerOwner, listPartnerApplications, listPartnerMemberships } from "@/src/partners/monitoria-partner";
import { getReferralOutboxOverview } from "@/src/partners/referral-outbox";
import { referralWritesEnabled, referralAttributionEnabled, referralSelfServiceEnabled, referralContactEnabled } from "@/src/partners/partner-gate";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { formatBrl } from "@/src/billing/pricing";
import { AdminShell } from "../admin-shell";
import styles from "../../indicacao/indicacao.module.css";
import { linkPartnerAccount, saveCommissionAgreement, declinePartnerApplication, reviewReferralDelivery, verifyCustomerPartnerIdentity } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Administração de indicações", robots: { index: false, follow: false } };

export default async function PartnerAdminPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const owner = await getPartnerOwner();
  if (!owner) notFound();
  const params = await searchParams;
  const [members, applications, outbox] = await Promise.all([
    listPartnerMemberships().catch(() => null), listPartnerApplications().catch(() => null), getReferralOutboxOverview().catch(() => null),
  ]);
  const contacts = referralContactEnabled() ? await createAdminClient().from("monitoria_referral_contacts")
    .select("id,organization_name,contact_email,contact_phone,created_at,email_status")
    .order("created_at",{ascending:false}).limit(100) : null;
  const linked = members?.filter(member => member.linkedUser) ?? [];
  const unlinked = members?.filter(member => !member.linkedUser) ?? [];
  const writable = referralWritesEnabled();
  return <AdminShell admin={{ email: owner.email }} active="referrals" eyebrow="PARCERIAS" title="Indicações" description="Aprove solicitações e registre condições negociadas. Nenhum repasse é automático.">
    <div className={styles.page}>
      {(params.salvo === "1" || params.vinculado === "1" || params.recusado === "1") && <p className={styles.notice} role="status">Operação concluída.</p>}
      {params.erro && <p className={styles.notice} role="status">A operação não foi concluída. Confira a conta, o parceiro e as condições.</p>}
      {contacts && <section className={styles.panel}><h2>Contatos indicados</h2>
        {contacts.error ? <p>Não foi possível carregar os contatos.</p> : !contacts.data?.length ? <p>Nenhum contato indicado.</p> :
          <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Quem indicou</th><th>E-mail</th><th>Telefone</th><th>Data</th><th>Aviso</th></tr></thead><tbody>
            {contacts.data.map(row=><tr key={row.id}><td>{row.organization_name}</td><td>{row.contact_email}</td><td>{row.contact_phone}</td><td>{new Date(row.created_at).toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"})}</td><td>{row.email_status==="sent"?"Enviado":row.email_status==="failed"?"Falha — nova tentativa":"Pendente"}</td></tr>)}
          </tbody></table></div>}
      </section>}
      {referralAttributionEnabled() && <section className={styles.panel}>
        <h2>Recuperação de indicações</h2>
        {outbox ? <>
          <p>{outbox.delivered} entregues · {outbox.queued} aguardando nova tentativa · {outbox.review} para conferência manual</p>
          <p>{outbox.reserved} referências reservadas (incluindo cadastros ainda não concluídos) · {outbox.conflicts} conflitos de vínculo para investigação</p>
          {outbox.items.length > 0 && <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Empresa</th><th>Cadastro</th><th>Motivo</th></tr></thead><tbody>
            {outbox.items.map(item=><tr key={item.organization_id}><td>{item.organizations?.name??"Empresa indisponível"}</td><td>{new Date(item.created_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})}</td><td>{item.source==="seller_invite"?"Indicação preservada · convite comercial":item.last_error==="link_unverified"?"Link não confirmado: "+item.referral_reference.slice(8):item.last_error==="identity_unverified"?"Identidade empresarial pendente":"Vínculo não aceito pelo hub"}</td></tr>)}
          </tbody></table></div>}
          {outbox.review>outbox.items.length && <p>Mostrando as {outbox.items.length} solicitações mais antigas.</p>}
          {outbox.review>0 && <p>Indicações não confirmadas ficam preservadas para conferência; não geram crédito automaticamente. O convite comercial não substitui a primeira indicação válida. Só autorize uma nova tentativa após confirmar a origem e conferir o CNPJ do novo cliente em uma fonte independente. A raiz do CNPJ evita autoindicações e duplicidades; nenhum repasse é automático.</p>}
          {outbox.items.length>0 && writable && <form className={styles.form} action={reviewReferralDelivery}>
            <label>Indicação<select name="organization" required defaultValue=""><option value="" disabled>Selecione</option>{outbox.items.map(item=><option key={item.organization_id} value={item.organization_id}>{item.organizations?.name??"Empresa indisponível"} · {new Date(item.created_at).toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"})}</option>)}</select></label>
            <label>Decisão<select name="decision" required defaultValue=""><option value="" disabled>Selecione</option><option value="retry">Autorizar nova tentativa após conferência</option><option value="dismiss">Encerrar sem atribuição</option></select></label>
            <label>CNPJ do cliente (para autorizar)<input name="verifiedCnpj" type="text" maxLength={18} placeholder="CNPJ independentemente conferido"/></label>
            <label><input name="identityConfirmed" type="checkbox" value="yes"/> Confirmei a origem e a identidade legal do cliente e do parceiro, sem autoindicação.</label>
            <label>Justificativa<textarea name="reason" required minLength={10} maxLength={500}/></label>
            <button type="submit" className="panel-primary-action">Registrar conferência</button>
          </form>}
        </> : <p>Fila indisponível. Nenhum registro foi alterado.</p>}
      </section>}
      {members === null || applications === null ? <p className={styles.notice} role="status">O hub de parceiros está indisponível. Nenhuma alteração foi realizada.</p> : <>
        <section className={styles.panel}>
          <h2>Solicitações pendentes ({applications.length}{applications.length === 200 ? "+" : ""})</h2>
          {!applications.length ? <p>Nenhuma solicitação pendente.</p> : <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Empresa</th><th>E-mail confirmado</th><th>Solicitação</th></tr></thead><tbody>
            {applications.map(app => <tr key={app.monitoria_user+":"+app.organization_id}><td>{app.organization_name}</td><td>{app.email}</td><td>{new Date(app.requested_at).toLocaleDateString("pt-BR", {timeZone:"America/Sao_Paulo"})}</td></tr>)}
          </tbody></table></div>}
          <p>Cadastre e aprove o parceiro no hub minhAi antes de vincular a conta. Conferir a identidade é obrigatório; o vínculo não concede acesso às câmeras do cliente indicado.</p>
          {writable && applications.length > 0 && unlinked.length > 0 && <form className={styles.form} action={linkPartnerAccount}>
            <label>Solicitação<select name="application" required defaultValue=""><option value="" disabled>Selecione</option>{applications.map(a => <option key={a.monitoria_user+":"+a.organization_id} value={a.monitoria_user+":"+a.organization_id}>{a.organization_name} · {a.email}</option>)}</select></label>
            <label>Parceiro aprovado no hub<select name="membership" required defaultValue=""><option value="" disabled>Selecione</option>{unlinked.map(m => <option key={m.membershipId} value={m.membershipId}>{m.companyName} · {m.slug}</option>)}</select></label>
            <button type="submit" className="panel-primary-action">Aprovar e vincular</button>
          </form>}
          {writable && applications.length > 0 && <form className={styles.form} action={declinePartnerApplication}>
            <label>Solicitação a recusar<select name="application" required defaultValue=""><option value="" disabled>Selecione</option>{applications.map(a => <option key={a.monitoria_user+":"+a.organization_id} value={a.monitoria_user+":"+a.organization_id}>{a.organization_name} · {a.email}</option>)}</select></label>
            <button type="submit" className="panel-primary-action">Recusar solicitação</button>
          </form>}
        </section>
        <section className={styles.panel}><h2>Parceiros ativos</h2>
          {!members.length ? <p>Nenhum parceiro ativo no hub.</p> : <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Parceiro</th><th>Vínculo</th><th>Comissão vigente</th><th>Pendente</th><th>Disponível</th><th>Paga</th><th>Estornos</th></tr></thead><tbody>
            {members.map(m => <tr key={m.membershipId}><td>{m.companyName}<small>{m.slug}</small></td><td>{m.linkedUser ? "Vinculado" : "Aguardando vínculo"}</td><td>{m.currentRate === null ? "Em negociação" : (m.currentRate / 100).toLocaleString("pt-BR") + "%"}</td><td>{formatBrl(m.balances.pending)}</td><td>{formatBrl(m.balances.available)}</td><td>{formatBrl(m.balances.paid)}</td><td>{formatBrl(m.balances.refundDebits)}</td></tr>)}
          </tbody></table></div>}
        </section>
        {writable && referralSelfServiceEnabled() && linked.length > 0 && <section className={styles.panel}><h2>Verificar identidade de participante automático</h2>
          <p>Confirme o CNPJ por fonte independente antes da primeira atribuição. O link já está disponível; a verificação evita autoindicações e duplicidades.</p>
          <form className={styles.form} action={verifyCustomerPartnerIdentity}>
            <label>Parceiro<select required name="membership" defaultValue=""><option value="" disabled>Selecione</option>{linked.map(m=><option key={m.membershipId} value={m.membershipId}>{m.companyName}</option>)}</select></label>
            <label>CNPJ verificado<input required name="cnpj" maxLength={18}/></label>
            <label className={styles.consent}><input type="checkbox" required name="identityConfirmed" value="yes"/>Confirmei a identidade empresarial do participante por fonte independente.</label>
            <button type="submit" className="panel-primary-action">Registrar identidade</button>
          </form>
        </section>}
        {writable && linked.length > 0 && <section className={styles.panel}><h2>Condição de comissão</h2>
          <p>Registre a condição individual de 5% a 40%, com vigência a partir de hoje ou de data futura. Valores já recebidos não são alterados.</p>
          <form className={styles.form} action={saveCommissionAgreement}>
            <label>Parceiro<select name="membership" required defaultValue=""><option value="" disabled>Selecione</option>{linked.map(m => <option key={m.membershipId} value={m.membershipId}>{m.companyName} · {m.slug}</option>)}</select></label>
            <label>Percentual<input required name="percent" type="number" min={5} max={40} step="0.01"/></label>
            <label>Início da vigência<input required type="date" name="startsAt" /></label>
            <label>Justificativa<textarea required name="reason" minLength={10} maxLength={500} /></label>
            <button type="submit" className="panel-primary-action">Registrar condição</button>
          </form>
        </section>}
        {!writable && <p className={styles.notice}>Modo somente leitura. Alterações não estão habilitadas.</p>}
      </>}
    </div>
  </AdminShell>;
}

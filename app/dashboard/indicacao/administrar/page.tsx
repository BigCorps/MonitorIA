import Link from "next/link";
import { notFound } from "next/navigation";
import { getPartnerOwner, listPartnerMemberships } from "@/src/partners/monitoria-partner";
import styles from "@/app/vip/homologacao/history.module.css";
import { linkPartnerAccount, saveCommissionAgreement } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Administração de parceiros", robots: { index: false, follow: false } };

export default async function PartnerAdminPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!await getPartnerOwner()) notFound();
  const params = await searchParams;
  const members = await listPartnerMemberships().catch(() => null);
  const linked = members?.filter(member => member.linkedUser) ?? [];
  const unlinked = members?.filter(member => !member.linkedUser) ?? [];
  return <main className={styles.page}>
    <header><h1>Administração de parceiros</h1><p>Condições individuais e vínculos aprovados manualmente.</p>
      <Link href="/dashboard/indicacao">Voltar para Indicação</Link></header>
    {params.salvo === "1" && <p role="status">Condição registrada no histórico.</p>}
    {params.vinculado === "1" && <p role="status">Conta vinculada ao parceiro.</p>}
    {params.erro && <p role="status">A operação não foi concluída. Confira os dados e a situação da parceria.</p>}
    {members === null ? <p role="status">A integração com o programa de parceiros está indisponível. Nenhuma alteração foi realizada.</p> : <>
      <section className={styles.panel}>
        <h2>Parceiros ativos</h2>
        {!members.length ? <p>Nenhum parceiro com link ativo no programa da MonitorIA. Cadastre e aprove o parceiro no hub da minhAi primeiro.</p> :
          <div className={styles.comparison}>{members.map(member => <article key={member.membershipId}>
            <h3>{member.companyName}</h3><p>{member.slug}</p>
            <p>{member.linkedUser ? "Conta vinculada" : "Aguardando vínculo da conta"} · {member.currentRate === null ? "Comissão não definida" : `${member.currentRate / 100}%`}</p>
          </article>)}</div>}
      </section>
      {unlinked.length > 0 && <section className={styles.panel}>
        <h2>Autorizar acesso de um parceiro</h2>
        <p>Selecione uma participação ativa da minhAi e confira a conta verificada da MonitorIA antes de vinculá-la. O vínculo não concede acesso às câmeras indicadas.</p>
        <form className={styles.comparison} action={linkPartnerAccount}>
          <label>Parceiro<select name="membership" required defaultValue=""><option value="" disabled>Selecione</option>
            {unlinked.map(member => <option key={member.membershipId} value={member.membershipId}>{member.companyName} · {member.slug}</option>)}</select></label>
          <label>Identificador da conta MonitorIA<input name="account" type="text" required autoComplete="off" /></label>
          <label>E-mail confirmado da conta<input name="email" type="email" required autoComplete="off" /></label>
          <button type="submit">Autorizar vínculo</button>
        </form>
      </section>}
      {linked.length > 0 && <section className={styles.panel}>
        <h2>Condição de comissão</h2>
        <p>Negocie individualmente de 5% a 40%. Acima de 20%, avalie a margem antes de registrar. A nova condição não altera recebimentos anteriores.</p>
        <form className={styles.comparison} action={saveCommissionAgreement}>
          <label>Parceiro<select name="membership" required defaultValue=""><option value="" disabled>Selecione</option>
            {linked.map(member => <option key={member.membershipId} value={member.membershipId}>{member.companyName} · {member.slug}</option>)}</select></label>
          <label>Comissão percentual<input name="percent" type="number" min={5} max={40} step="0.01" required /></label>
          <label>Início da vigência<input name="startsAt" type="date" required /></label>
          <label>Justificativa<textarea name="reason" minLength={10} maxLength={500} required /></label>
          <button type="submit">Registrar condição negociada</button>
        </form>
      </section>}
    </>}
  </main>;
}

import { notFound } from "next/navigation";
import { getPartnerOwner, partnerHub } from "@/src/partners/monitoria-partner";
import styles from "@/app/vip/homologacao/history.module.css";
import { saveCommissionAgreement } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Condições de parceria", robots: { index: false, follow: false } };

export default async function PartnerAdminPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const owner = await getPartnerOwner();
  const hub = partnerHub();
  if (!owner || !hub) notFound();
  const params = await searchParams;
  return <main className={styles.page}>
    <h1>Condições de parceria</h1>
    <section className={styles.panel}>
      <form className={styles.comparison} action={saveCommissionAgreement}>
        <label>Identificador da participação<input name="membership" type="text" required /></label>
        <label>Comissão percentual<input name="percent" type="number" min={5} max={40} step="0.01" required /></label>
        <label>Início da vigência<input name="startsAt" type="date" required /></label>
        <label>Justificativa<textarea name="reason" minLength={10} maxLength={500} required /></label>
        <button type="submit">Registrar condição negociada</button>
      </form>
      {params.salvo === "1" && <p role="status">Condição registrada no histórico.</p>}
      {params.erro && <p role="status">A condição não foi registrada. Confira os dados e a situação da parceria.</p>}
    </section>
  </main>;
}

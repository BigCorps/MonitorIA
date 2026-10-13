import Link from "next/link";
import { createClient } from "@/src/lib/supabase/server";
import { formatTrialDate } from "@/src/trial/status";
import styles from "./trial.module.css";

/** Event cards are always read through the customer's RLS-scoped session. */
export async function StandardTrialEvents({
  organizationId, trialId,
}: {
  organizationId: string;
  trialId: string;
}) {
  const supabase = await createClient();
  const now = new Date().toISOString();
  const { data, error } = await supabase.from("events")
    .select("id,headline,summary,started_at")
    .eq("organization_id", organizationId)
    .eq("trial_run_id", trialId)
    .is("deleted_at", null)
    .or(`expires_at.is.null,expires_at.gt.${now}`)
    .order("started_at", { ascending: false })
    .limit(12);
  if (error) {
    return <section className={styles.standardEventPanel}>
      <h3>Acontecimentos do seu teste</h3>
      <p>Não foi possível carregar os acontecimentos agora. Tente novamente.</p>
    </section>;
  }
  return (
    <section className={styles.standardEventPanel}>
      <header>
        <span>RESULTADOS EM TEMPO REAL</span>
        <h3>Acontecimentos do seu teste</h3>
      </header>
      {data?.length ? (
        <div className={styles.standardEventList}>
          {data.map(event => (
            <Link key={event.id} href={`/dashboard/events/${encodeURIComponent(String(event.id))}`}>
              <small>{formatTrialDate(String(event.started_at))}</small>
              <strong>{String(event.headline ?? "Acontecimento identificado")}</strong>
              <p>{String(event.summary ?? "Abra para conferir os detalhes.")}</p>
            </Link>
          ))}
        </div>
      ) : (
        <div className={styles.standardEventEmpty}>
          <strong>Aguardando os primeiros acontecimentos</strong>
          <p>O MonitorIA organiza os registros assim que a análise encontra algo relevante. Uma câmera online não significa que um acontecimento já foi detectado.</p>
        </div>
      )}
      <Link className={styles.standardEventMore} href="/dashboard/events">Explorar todos os acontecimentos</Link>
    </section>
  );
}

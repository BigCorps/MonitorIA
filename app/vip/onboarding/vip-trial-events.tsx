import Link from "next/link";
import { getSalesTrialResultsForOrganization } from "@/src/lib/trial-results";
import { createClient } from "@/src/lib/supabase/server";
import { formatTrialDate } from "@/src/trial/status";
import styles from "./vip-onboarding.module.css";

export async function VipTrialEvents({ organizationId, trialId }: {
  organizationId: string;
  trialId: string;
}) {
  let result;
  const visibleIds = new Set<string>();
  try {
    result = await getSalesTrialResultsForOrganization(organizationId);
    if (result?.organizationId === organizationId && result.trialId === trialId && result.recentEvents.length) {
      // The shared summary loader is administrative. Recheck visibility with
      // the user's session, RLS and retention before displaying any record.
      const supabase = await createClient();
      const { data, error } = await supabase.from("events").select("id")
        .eq("organization_id", organizationId)
        .eq("trial_run_id", trialId)
        .in("id", result.recentEvents.map(event => event.id))
        .is("deleted_at", null)
        .gt("expires_at", new Date().toISOString());
      if (error) throw new Error("vip_trial_events_unavailable");
      for (const row of data ?? []) visibleIds.add(String(row.id));
    }
  } catch {
    return (
      <section className={styles.trialEvents} aria-label="Acontecimentos">
        <h3>Acontecimentos</h3>
        <p>Não foi possível atualizar os acontecimentos agora. A atualização automática tentará novamente.</p>
      </section>
    );
  }
  const events = result?.organizationId === organizationId && result.trialId === trialId
    ? result.recentEvents.filter(event => visibleIds.has(event.id)) : [];

  return (
    <section className={styles.trialEvents} aria-label="Acontecimentos">
      <header>
        <div><span>ACONTECIMENTOS</span><h3>O que aconteceu no piloto</h3></div>
        <Link href="/dashboard/trial/results">Ver resultados</Link>
      </header>
      <p>Até 12 registros recentes, atualizados automaticamente.</p>
      {events.length ? (
        <div className={styles.trialEventList}>
          {events.map(event => (
            <Link key={event.id} href={`/dashboard/events/${event.id}`} prefetch={false} className={styles.trialEvent}>
              <span>{event.cameraName} · {event.typeLabel}</span>
              <h4>{event.headline}</h4>
              <p>{event.summary}</p>
              <time dateTime={event.startedAt}>{formatTrialDate(event.startedAt)}</time>
              {event.requiresReview ? <small>Revisão recomendada</small> : null}
            </Link>
          ))}
        </div>
      ) : (
        <p>Os acontecimentos aparecerão aqui assim que forem consolidados.</p>
      )}
    </section>
  );
}

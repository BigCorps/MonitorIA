import Link from "next/link";
import { createClient } from "@/src/lib/supabase/server";
import { formatTrialDate } from "@/src/trial/status";
import { EventThumbnailImage } from "../events/event-thumbnail";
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
  // Reuse the RLS-protected image assets already used on the main event timeline.
  // Only query thumbnails for the 12 visible events in this same organization.
  const thumbnails = new Map<string, { id: string; priority: number }>();
  if (!error && data?.length) {
    const { data: assets, error: mediaError } = await supabase
      .from("storage_assets")
      .select("id,event_id,kind,mime_type,frame_label")
      .eq("organization_id", organizationId)
      .in("event_id", data.map(event => String(event.id)))
      .in("kind", ["event_keyframe", "analysis_frame"])
      .in("mime_type", ["image/jpeg", "image/png", "image/webp"])
      .eq("status", "ready")
      .is("deleted_at", null)
      .or(`expires_at.is.null,expires_at.gt.${now}`)
      .order("captured_at", { ascending: true });

    if (mediaError) {
      console.error("Falha ao consultar miniaturas do teste:", mediaError.message);
    } else {
      for (const asset of assets ?? []) {
        if (!asset.event_id) continue;
        const priority = (asset.kind === "event_keyframe" ? 0 : 10) +
          (asset.frame_label === "peak" ? 0 :
           asset.frame_label === "start" ? 1 :
           asset.frame_label === "end" ? 2 : 3);
        const id = String(asset.event_id);
        const previous = thumbnails.get(id);
        if (!previous || priority < previous.priority) {
          thumbnails.set(id, { id: String(asset.id), priority });
        }
      }
    }
  }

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
            <Link key={event.id} prefetch={false} href={`/dashboard/events/${encodeURIComponent(String(event.id))}`}>
              <span className={styles.standardEventThumbnail}>
                {thumbnails.get(String(event.id))?.id ? (
                  <EventThumbnailImage assetId={thumbnails.get(String(event.id))!.id} />
                ) : (
                  <img src="/favicon.svg" alt="" />
                )}
              </span>
              <span className={styles.standardEventCopy}>
                <small>{formatTrialDate(String(event.started_at))}</small>
                <strong>{String(event.headline ?? "Acontecimento identificado")}</strong>
                <p>{String(event.summary ?? "Abra para conferir os detalhes.")}</p>
              </span>
            </Link>
          ))}
        </div>
      ) : (
        <div className={styles.standardEventEmpty}>
          <strong>Aguardando os primeiros acontecimentos</strong>
          <p>A MonitorIA organiza os registros assim que a análise encontra algo relevante. Uma câmera online não significa que um acontecimento já foi detectado.</p>
        </div>
      )}
      <Link className={styles.standardEventMore} href="/dashboard/events">Explorar todos os acontecimentos</Link>
    </section>
  );
}

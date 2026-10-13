import Link from "next/link";
import { getSalesTrialResultsForOrganization } from "@/src/lib/trial-results";
import { createClient } from "@/src/lib/supabase/server";
import { EVENT_TYPE_LABELS } from "@/src/lib/event-labels";
import { VipEventMedia } from "./vip-event-media";
import { vipDisplayText } from "./vip-display-text";
import { formatTrialDate } from "@/src/trial/status";
import styles from "./vip-onboarding.module.css";

export async function VipTrialEvents({ organizationId, trialId }: {
  organizationId: string;
  trialId: string;
}) {
  let result;
  const mediaByEvent = new Map<string, { imageId: string | null; clipId: string | null }>();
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
      if (visibleIds.size) {
        const { data: assets, error: mediaError } = await supabase.from("storage_assets")
          .select("id,event_id,kind,mime_type,frame_label")
          .eq("organization_id", organizationId)
          .in("event_id", [...visibleIds])
          .in("kind", ["event_keyframe", "analysis_frame", "preserved_clip"])
          .eq("status", "ready").is("deleted_at", null)
          .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
          .order("captured_at", { ascending: true });
        if (mediaError) throw new Error("vip_trial_media_unavailable");
        for (const asset of assets ?? []) {
          const eventId = String(asset.event_id);
          const media = mediaByEvent.get(eventId) ?? { imageId: null, clipId: null };
          if (asset.kind === "preserved_clip" && asset.mime_type === "video/mp4" && !media.clipId) media.clipId = String(asset.id);
          if (["event_keyframe", "analysis_frame"].includes(String(asset.kind)) && ["image/jpeg", "image/png", "image/webp"].includes(String(asset.mime_type)) && (!media.imageId || asset.frame_label === "peak")) media.imageId = String(asset.id);
          mediaByEvent.set(eventId, media);
        }
      }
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
          {events.map(event => {
            const title = vipDisplayText(event.headline);
            const media = mediaByEvent.get(event.id);
            return (
              <article key={event.id} className={styles.trialEvent}>
                <VipEventMedia title={title} imageId={media?.imageId ?? null} clipId={media?.clipId ?? null} />
                <Link href={`/dashboard/events/${event.id}`} prefetch={false} className={styles.trialEventDetails}>
                  <span>{vipDisplayText(event.cameraName)} · {EVENT_TYPE_LABELS[event.type] ?? vipDisplayText(event.typeLabel)}</span>
                  <h4>{title}</h4>
                  <p>{vipDisplayText(event.summary)}</p>
                  <time dateTime={event.startedAt}>{formatTrialDate(event.startedAt)}</time>
                  {event.requiresReview ? <small>Revisão recomendada</small> : null}
                  <small>Ver detalhes →</small>
                </Link>
              </article>
            );
          })}
        </div>
      ) : (
        <p>Os acontecimentos aparecerão aqui assim que forem consolidados.</p>
      )}
    </section>
  );
}

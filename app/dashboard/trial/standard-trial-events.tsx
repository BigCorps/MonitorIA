import Link from "next/link";
import { createClient } from "@/src/lib/supabase/server";
import { formatTrialDate } from "@/src/trial/status";
import { EventThumbnailImage } from "../events/event-thumbnail";
import { pickTrialActivitySamples, type TrialActivitySample } from "@/src/lib/trial-activity";
import styles from "./trial.module.css";

/** Event cards are always read through the customer's RLS-scoped session. */
export async function StandardTrialEvents({
  organizationId, trialId, cameraId, captureStartedAt,
}: {
  organizationId: string;
  trialId: string;
  cameraId: string | null;
  captureStartedAt: string | null;
}) {
  const supabase = await createClient();
  const now = new Date().toISOString();
  const { data, error } = await supabase.from("events")
    .select("id,headline,summary,started_at")
    .eq("organization_id", organizationId)
    .eq("trial_run_id", trialId)
    // The same trial row is reusable after selecting another camera.
    .eq("camera_id", cameraId ?? "00000000-0000-0000-0000-000000000000")
    .gte("started_at", captureStartedAt ?? now)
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

  // This pilot's strict security gate correctly drops unverified activity.
  // Show real, sparse, RLS-authorized motion samples in the trial UI instead
  // of manufacturing events or sending security notifications.
  const viaNorteTrial =
    organizationId === "85cae213-d3eb-4e91-abea-b6db7be4f866";
  let recentAnalysisCount: number | null = null;
  let lastAnalysisAt: string | null = null;
  let activitySamples: Array<TrialActivitySample & { imageId: string }> = [];
  if (viaNorteTrial) {
    const since = new Date(Math.max(
      Date.now() - 24 * 60 * 60 * 1000,
      captureStartedAt ? new Date(captureStartedAt).getTime() : Date.now(),
    )).toISOString();
    const { data: analysisRows, count, error: analysisError } = await supabase
      .from("analysis_jobs")
      .select("id,started_at,created_at,local_metrics", { count: "exact" })
      .eq("organization_id", organizationId)
      .eq("trial_run_id", trialId)
      .eq("camera_id", cameraId ?? "00000000-0000-0000-0000-000000000000")
      .eq("status", "completed")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(180);

    if (analysisError) {
      console.error("Falha ao carregar atividade do teste:", analysisError.message);
    } else {
      recentAnalysisCount = count ?? (analysisRows?.length ?? 0);
      lastAnalysisAt = analysisRows?.[0]?.created_at ?? null;
      const samples = pickTrialActivitySamples(analysisRows ?? []);
      if (samples.length) {
        const { data: frameRows, error: frameError } = await supabase
          .from("storage_assets")
          .select("id,analysis_job_id,frame_label,kind")
          .eq("organization_id", organizationId)
          .eq("trial_run_id", trialId)
          .eq("camera_id", cameraId ?? "00000000-0000-0000-0000-000000000000")
          .eq("kind", "analysis_frame")
          .eq("status", "ready")
          .is("deleted_at", null)
          .or(`expires_at.is.null,expires_at.gt.${now}`)
          .in("analysis_job_id", samples.map((sample) => sample.id))
          .limit(48);

        if (frameError) {
          console.error("Falha ao carregar imagens da atividade:", frameError.message);
        } else {
          const frames = new Map<string, { id: string; priority: number }>();
          for (const frame of frameRows ?? []) {
            const jobId = frame.analysis_job_id ? String(frame.analysis_job_id) : null;
            if (!jobId) continue;
            const priority = frame.frame_label === "peak" ? 0 :
              frame.frame_label === "extra" ? 1 :
              frame.frame_label === "start" ? 2 : 3;
            const previous = frames.get(jobId);
            if (!previous || priority < previous.priority) {
              frames.set(jobId, { id: String(frame.id), priority });
            }
          }
          activitySamples = samples
            .map((sample) => ({
              ...sample,
              imageId: frames.get(sample.id)?.id ?? "",
            }))
            .filter((sample) => Boolean(sample.imageId));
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
      {recentAnalysisCount !== null ? (
        <div className={styles.standardActivityStatus} role="status">
          <strong>
            Monitoramento ativo · {recentAnalysisCount.toLocaleString("pt-BR")} análises concluídas nas últimas 24 horas
          </strong>
          <p>
            A IA continua analisando a movimentação da câmera. Registros sem
            comprovação de consumo, abertura ou ocultação não são alertas de perdas.
          </p>
          {lastAnalysisAt ? (
            <small>Última análise: {formatTrialDate(lastAnalysisAt)}</small>
          ) : null}
        </div>
      ) : null}
      {activitySamples.length ? (
        <div className={styles.standardActivitySection}>
          <h4>Atividade observada na câmera</h4>
          <p>
            Imagens reais de momentos com movimento, exibidas para acompanhar o
            teste. São registros informativos, não alertas de segurança.
          </p>
          <div className={styles.standardActivityList}>
            {activitySamples.map((sample) => (
              <div key={sample.id} className={styles.standardActivityItem}>
                <span className={styles.standardEventThumbnail}>
                  <EventThumbnailImage
                    assetId={sample.imageId}
                    alt="Imagem do movimento registrado na câmera durante o teste"
                  />
                </span>
                <span className={styles.standardEventCopy}>
                  <small>{formatTrialDate(sample.started_at ?? sample.created_at)}</small>
                  <strong>Movimentação registrada e analisada</strong>
                  <p>Sem gesto de consumo, abertura ou ocultação confirmado pela IA.</p>
                  <small className={styles.standardActivityLabel}>Registro informativo · não é alerta</small>
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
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

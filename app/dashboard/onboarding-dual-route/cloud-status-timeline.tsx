import Link from "next/link";
import type { CloudAssistedStatusSnapshot } from "@/src/onboarding/dual-route/contract";
import { cloudStateCopy } from "@/src/onboarding/dual-route/copy";
import { resolveCloudTimeline } from "@/src/onboarding/dual-route/timeline";
import styles from "./dual-route.module.css";

export function CloudStatusTimeline({
  snapshot,
  diagnosisDone,
  statusFresh = true,
}: {
  snapshot: CloudAssistedStatusSnapshot | null;
  diagnosisDone: boolean;
  statusFresh?: boolean;
}) {
  const timeline = resolveCloudTimeline(snapshot, diagnosisDone);

  return (
    <div className={styles.timelineBox}>
      <ol className={styles.timeline} aria-label="Andamento da conexão sem computador">
        {timeline.steps.map((step, index) => {
          const copy = cloudStateCopy[step.state];
          return (
            <li key={step.state} data-status={step.status} aria-current={step.status === "current" ? "step" : undefined}>
              <span aria-hidden="true">{step.status === "done" ? "✓" : index + 1}</span>
              <div>
                <strong>{copy.title}</strong>
                <small>
                  {step.status === "done" ? copy.done : copy.waiting}
                </small>
                {step.state === "first_image" && step.status === "done" && snapshot?.camerasWithImage ? (
                  <small>{snapshot.camerasWithImage} câmera(s) com imagem real.</small>
                ) : null}
              </div>
              <em>
                {step.status === "done" ? "Concluído" : step.status === "current" ? "Agora" : "Depois"}
              </em>
            </li>
          );
        })}
      </ol>

      {timeline.incompatible ? (
        <div className={styles.incompatibleBox} role="status">
          <strong>{cloudStateCopy.incompatible.title}</strong>
          <p>{snapshot?.reason || cloudStateCopy.incompatible.done}</p>
          <p>
            Nenhum teste foi iniciado e nada foi cobrado. Você ainda pode usar um computador no
            local ou testar a MonitorIA com uma gravação.
          </p>
          <div className={styles.inlineActions}>
            <Link href="/dashboard?rota=computador" className="panel-secondary-action">
              Usar um computador no local
            </Link>
            <Link href="/dashboard/recordings" className="panel-secondary-action">
              Testar com uma gravação
            </Link>
          </div>
        </div>
      ) : null}

      {timeline.canChooseTrial && statusFresh ? (
        <div className={styles.readyBox} role="status">
          <strong>A MonitorIA está pronta</strong>
          <p>Agora escolha entre 24 horas com 1 câmera ou 60 minutos com até 6 câmeras.</p>
          <Link href="/dashboard/commercial-choice" className="panel-primary-action">
            Escolher teste ou plano
          </Link>
        </div>
      ) : null}
    </div>
  );
}

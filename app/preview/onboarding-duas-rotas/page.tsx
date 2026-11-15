import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { appConfig } from "@/src/lib/app-config";
import {
  CLOUD_ASSISTED_STATES,
  ONBOARDING_DUAL_ROUTE_CONTRACT_VERSION,
  type CloudAssistedState,
  type CloudAssistedStatusSnapshot,
} from "@/src/onboarding/dual-route/contract";
import { cloudStateCopy } from "@/src/onboarding/dual-route/copy";
import { isOnboardingDualRoutePreviewEnabled } from "@/src/onboarding/dual-route/flag";
import { isCloudAssistedBackendActive } from "@/src/cloud-assisted/activation";
import { DualRouteChooser } from "@/app/dashboard/onboarding-dual-route/dual-route-chooser";
import { CloudStatusTimeline } from "@/app/dashboard/onboarding-dual-route/cloud-status-timeline";
import firstRun from "@/app/dashboard/first-run.module.css";
import styles from "./preview.module.css";

export const metadata: Metadata = {
  title: "Pré-visualização do onboarding",
  robots: { index: false, follow: false, noarchive: true },
};

export const dynamic = "force-dynamic";

/**
 * Pré-visualização visual, sem login e sem dados reais. Só abre com
 * MONITORIA_ONBOARDING_DUAL_ROUTE_PREVIEW=true e nunca em produção.
 * Os estados abaixo são exemplos do contrato, não andamento de um cliente.
 */
export default function OnboardingDualRoutePreviewPage() {
  if (!isOnboardingDualRoutePreviewEnabled()) notFound();

  const sample = (state: CloudAssistedState): CloudAssistedStatusSnapshot => ({
    contractVersion: ONBOARDING_DUAL_ROUTE_CONTRACT_VERSION,
    state,
    updatedAt: "2026-11-14T12:00:00.000Z",
    camerasWithImage: state === "first_image" || state === "ready" ? 4 : undefined,
  });

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <span>PRÉ-VISUALIZAÇÃO · SEM DADOS REAIS</span>
        <h1>Onboarding com duas rotas</h1>
        <p>Exemplo do primeiro acesso com a opção ativada. Nada aqui grava, cobra ou inicia teste.</p>
      </header>

      <section className={firstRun.firstRunCard} data-testid="preview-chooser">
        <DualRouteChooser
          localRoute={
            <div className={firstRun.firstRunBody}>
              <div className={styles.placeholder}>
                Aqui aparece, sem nenhuma alteração, o caminho atual: abrir a MonitorIA no computador da
                loja, usar o código de conexão e procurar as câmeras.
              </div>
            </div>
          }
          siteId="00000000-0000-4000-8000-000000000000"
          backendEnabled={isCloudAssistedBackendActive()}
          siteName="Loja do centro"
          defaultCameraCount={4}
          whatsappNumber={appConfig.whatsappNumber}
        />
      </section>

      <section className={styles.gallery} aria-label="Estados da conexão sem computador">
        <h2>Estados do andamento</h2>
        <article data-testid="state-local-only">
          <h3>Diagnóstico concluído, sem resposta do serviço</h3>
          <CloudStatusTimeline snapshot={null} diagnosisDone />
        </article>
        {CLOUD_ASSISTED_STATES.filter((state) => state !== "diagnosis").map((state) => (
          <article key={state} data-testid={`state-${state}`}>
            <h3>{cloudStateCopy[state].title}</h3>
            <CloudStatusTimeline snapshot={sample(state)} diagnosisDone />
          </article>
        ))}
      </section>
    </main>
  );
}

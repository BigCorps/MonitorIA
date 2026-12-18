import {getManagedBilling} from "@/src/lib/managed-billing";
import { hasSyndataAssistedSetup } from "@/src/lib/syndata-pilot-setup";
import { SyndataPilotInstallerCard } from "./syndata-pilot-installer-card";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  requireAuthenticatedUser,
} from "@/src/lib/auth";
import {
  getCurrentOrganization,
  getDashboardData,
  getOrganizationSetupCameras,
  getOrganizationSites,
  getSiteAgentStatus,
} from "@/src/lib/dashboard-data";
import {
  readOnboardingIntake,
} from "@/src/lib/onboarding-intake";
import {
  eventTypeLabel,
} from "@/src/lib/event-labels";
import { DashboardSidebar } from "./dashboard-sidebar";
import { ProtectDashboardCard } from "@/app/protect/ProtectDashboardCard";
import { protectEntryDestination } from "@/src/protect/entry";
import { createClient } from "@/src/lib/supabase/server";
import { EventsRealtimeRefresh } from "./events/events-realtime-refresh";
import { AgentStorageWarning } from "./agent-storage-warning";
import { getAgentDiskWarnings } from "@/src/lib/agent-storage-health";
import styles from "./overview.module.css";
import { getDashboardSourceContext } from "@/src/lib/source-context";
import { FirstRunSetup } from "./first-run-setup";
import { getVipProjectForOrganization } from "@/src/vip/server";
import { getStandardOnboardingState } from "@/src/lib/standard-onboarding-state";
import { getDashboardPeriodNotice } from "@/src/lib/dashboard-period";
import { DashboardPeriodRemaining } from "./dashboard-period-remaining";
import {
  getFirstRunStatusAction,
} from "./first-run-status";

export const metadata = {
  title: "Visão geral",
};
export const dynamic = "force-dynamic";

type Props = {
  searchParams: Promise<
    Record<
      string,
      string | string[] | undefined
    >
  >;
};

const planLabels: Record<string, string> = {
  basic: "Econômico",
  standard: "Equilibrado",
  intensive: "Detalhado",
};

function greeting(timeZone: string) {
  const hour = Number(
    new Intl.DateTimeFormat("pt-BR", {
      timeZone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(new Date()),
  );

  if (hour < 12) return "Bom dia";
  if (hour < 18) return "Boa tarde";
  return "Boa noite";
}

function eventTime(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export default async function DashboardPage({ searchParams }: Props) {
  const user = await requireAuthenticatedUser();
  const protect = await protectEntryDestination(await createClient(), "/dashboard");
  if (protect) redirect(protect);
  const organization = await getCurrentOrganization(user.id);

  if (!organization) redirect("/onboarding");
  const [managed, assistedSetup, sites] = await Promise.all([
    getManagedBilling(organization.id),
    hasSyndataAssistedSetup(organization.id),
    getOrganizationSites(organization.id),
  ]);
  if (!sites.length) redirect("/onboarding");

  const site = sites[0];
  const params = await searchParams;
  const message = typeof params.message === "string" ? params.message : null;
  const showEventsAction = Boolean(
    message && /(teste|demonstração).*(iniciad|andamento)/i.test(message),
  );

  const [firstRun, vipProject, periodNotice] = await Promise.all([
    managed?.assistedSetup ? Promise.resolve(null) : getFirstRunStatusAction(),
    getVipProjectForOrganization(organization.id),
    getDashboardPeriodNotice(organization.id),
  ]);
  // A managed cloud customer with a current paid period may add more cameras
  // gradually. Do not send them back to first-installation UI for placeholders.
  // This preference affects presentation only; the normal commercial gate
  // and per-camera entitlements still decide access and capture.
  const managedOperational = managed?.operationalDashboard === true &&
    periodNotice?.kind === "monthly" && Date.parse(periodNotice.expiresAt) > Date.now();

  if (firstRun && !assistedSetup && !managedOperational && firstRun.stage < 5) {
    const [cameras, agent] = await Promise.all([
      getOrganizationSetupCameras(organization.id),
      getSiteAgentStatus(organization.id),
    ]);
    const intake = readOnboardingIntake(user.user_metadata);

    return (
      <FirstRunSetup
        organizationName={organization.name}
        userEmail={user.email ?? null}
        site={site}
        cameras={cameras}
        agentPaired={agent.paired}
        defaultCameraCount={intake.cameraCount}
        stage={firstRun.stage}
        message={message}
      />
    );
  }

  // Durante o trial, o cliente deve continuar na jornada de prova de valor,
  // sem cair na home operacional antes de contratar.
  if (!vipProject || vipProject.status === "cancelled") {
    const onboarding = await getStandardOnboardingState(organization.id);
    if (onboarding.required) {
      redirect(onboarding.trialMode === "sales_assisted"
        ? "/dashboard/trial/sales"
        : onboarding.trialStatus
          ? "/dashboard/trial"
          : "/dashboard/commercial-choice");
    }
  }

  const [data, cameras, sourceContext, diskWarnings] = await Promise.all([
    getDashboardData(organization, site),
    getOrganizationSetupCameras(organization.id),
    getDashboardSourceContext(organization.id),
    getAgentDiskWarnings(organization.id),
  ]);
  const periodRenderedAt = new Date().toISOString();

  // A página comercial apresenta apenas o monitoramento contínuo.
  // A análise avulsa permanece exclusiva da jornada de primeiro acesso.
  const progress = [true, sourceContext.liveCameraCount > 0, sourceContext.agentCount > 0];
  const completed = progress.filter(Boolean).length;
  const setupComplete = completed === progress.length;

  const connectedSiteCount = new Set(cameras.filter(camera =>
    camera.sourceKind === "live_camera" && camera.status === "online" && camera.pairingStatus === "paired"
  ).map(camera => camera.siteId)).size;

  const metrics = [
    { label: "Câmeras conectadas", value: String(sourceContext.liveCameraCount),
      helper: sourceContext.liveCameraCount ? "monitoramento contínuo" : "aguardando configuração" },
    { label: "Locais conectados", value: String(connectedSiteCount),
      helper: connectedSiteCount ? "locais com câmera online" : "nenhum local conectado" },
    {
      label: "Hoje",
      value: String(data.eventsToday),
      helper: data.eventsToday
        ? "acontecimentos registrados"
        : "nenhum acontecimento",
    },
    {
      label: "Plano atual",
      value: managed?"Integração":vipProject?.status === "active"
        ? `VIP ${vipProject.selectedPlanCode.replace(/^vip/i, "")}`
        : planLabels[organization.planCode] ?? organization.planCode,
      helper: "configuração da organização",
    },
  ];

  const steps = [
    { title: "Local cadastrado", text: `${site.name} · ${site.timezone}` },
    { title: "Câmera cadastrada", text: "Nome, local e perfil de monitoramento definidos." },
    { title: "Computador conectado", text: "Monitoramento e envio de acontecimentos funcionando." },
  ];

  return (
    <main className="dashboard-shell">
      <DashboardSidebar
        organizationName={organization.name}
        userEmail={user.email}
        active="overview"
      />

      <section
        className={`dashboard-content ${styles.content}`}
        id="visao-geral"
      >
        <header className="dashboard-header">
          <div>
            <span className="dashboard-eyebrow">
              VISÃO GERAL · {organization.name.toUpperCase()}
            </span>
            <h1>{greeting(site.timezone)}. Veja o que importa agora.</h1>
            <p>
              Monitoramento visual da organização {organization.name}, sem misturar configurações técnicas com a rotina diária.
            </p>
          </div>

          <Link href="/dashboard/events" className="back-link">
            Abrir monitoramento →
          </Link>
        </header>

        <SyndataPilotInstallerCard organizationId={organization.id} role={organization.role} />
        <ProtectDashboardCard organizationId={organization.id} />

        {message ? (
          <div
            className="dashboard-message"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "14px",
              flexWrap: "wrap",
            }}
          >
            <span>{message}</span>
            {showEventsAction ? (
              <Link href="/dashboard/events" className="back-link">
                Ver acontecimentos →
              </Link>
            ) : null}
          </div>
        ) : null}

        {periodNotice ? (
          <section
            className={styles.periodBanner}
            data-urgent={Date.parse(periodNotice.expiresAt) - Date.now() <= 24 * 60 * 60 * 1000}
            aria-label="Vencimento do seu período"
          >
            <div className={styles.periodBannerCopy}>
              <span>{periodNotice.title}</span>
              <p>
                Vencimento em{" "}
                {new Intl.DateTimeFormat("pt-BR", {
                  day: "2-digit",
                  month: "2-digit",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: site.timezone,
                }).format(new Date(periodNotice.expiresAt))}
              </p>
            </div>
            <div className={styles.periodBannerActions}>
              <div className={styles.periodTimer}>
                <small>Tempo restante</small>
                <DashboardPeriodRemaining
                  expiresAt={periodNotice.expiresAt}
                  renderedAt={periodRenderedAt}
                />
              </div>
              <Link href={periodNotice.detailsHref}>Ver plano</Link>
            </div>
          </section>
        ) : null}

        {!periodNotice && managed?.assistedSetup === "waiting_connection" ? (
          <section className={styles.periodBanner} aria-label="Configuração assistida">
            <div className={styles.periodBannerCopy}>
              <span>Configuração assistida</span>
              <p>Seu teste de 24 horas começa após a confirmação da conexão das câmeras. Nenhum dia do plano mensal será consumido nesta etapa.</p>
            </div>
            <div className={styles.periodBannerActions}>
              <Link href="/dashboard/cameras">Ver câmeras</Link>
            </div>
          </section>
        ) : null}

        <AgentStorageWarning warnings={diskWarnings} />

        <section className={styles.aiCard}>
          <div className={styles.aiCopy}>
            <span>PESQUISE DO SEU JEITO</span>
            <h2>
              Use a Pesquisa IA da MonitorIA ou conecte a IA que sua equipe já utiliza.
            </h2>
            <p>
              Pergunte o que aconteceu, compare períodos, encontre evidências e
              consulte a operação pela MonitorIA, ChatGPT, Claude ou Cursor.
            </p>

            <div className={styles.integrationChips}>
              <span>MonitorIA</span>
              <span>ChatGPT</span>
              <span>Claude</span>
              <span>Cursor</span>
              <span>MCP</span>
            </div>
          </div>

          <div className={styles.aiActions}>
            <Link href="/dashboard/search" className={styles.primaryAction}>
              Abrir Pesquisa IA
            </Link>
            <Link
              href="/dashboard/profile/mcp-connections"
              className={styles.secondaryAction}
            >
              Conectar minha própria IA
            </Link>
          </div>
        </section>

        <div className={styles.metrics}>
          {metrics.map((metric) => (
            <article key={metric.label}>
              <span>{metric.label}</span>
              <strong>{metric.value}</strong>
              <small>{metric.helper}</small>
            </article>
          ))}
        </div>

        <div className={styles.mainGrid}>
          <section className={styles.timelineCard}>
            <div className={styles.sectionHeading}>
              <div>
                <span>ACONTECIMENTOS RECENTES</span>
                <h2>O que aconteceu</h2>
              </div>
              <div className={styles.liveActions}>
                <EventsRealtimeRefresh organizationId={organization.id} context="overview" />
                <Link href="/dashboard/events">Ver linha do tempo →</Link>
              </div>
            </div>

            {data.recentEvents.length ? (
              <div className={styles.eventList}>
                {data.recentEvents.map((event) => (
                  <article key={event.id}>
                    <time>{eventTime(event.startedAt, site.timezone)}</time>
                    <div>
                      <strong>{event.headline}</strong>
                      <span>{eventTypeLabel(event.type)}</span>
                    </div>
                    <small>
                      {Math.round(event.confidence * 100)}%
                      {event.requiresReview ? " · revisar" : ""}
                    </small>
                  </article>
                ))}
              </div>
            ) : (
              <div className={styles.emptyState}>
                <strong>Nenhum acontecimento hoje</strong>
                <p>
                  Os registros aparecerão aqui quando a MonitorIA detectar algo relevante.
                </p>
              </div>
            )}
          </section>

          <section className={styles.statusCard}>
            <div className={styles.sectionHeading}>
              <div>
                <span>
                  CÂMERAS E INSTALAÇÃO
                </span>
                <h2>
                  {setupComplete ? "Tudo conectado" : "Conclua a configuração"}
                </h2>
              </div>
              <span
                className={
                  setupComplete
                    ? styles.okBadge
                    : styles.pendingBadge
                }
              >
                {completed} de {progress.length}
              </span>
            </div>

            <div className={styles.steps}>
              {steps.map((step, index) => (
                <article key={step.title} data-complete={progress[index]}>
                  <span>{progress[index] ? "✓" : index + 1}</span>
                  <div>
                    <strong>{step.title}</strong>
                    <p>{step.text}</p>
                  </div>
                </article>
              ))}
            </div>

            <div className={styles.cardActions}>
              <Link href="/dashboard/cameras">Gerenciar câmeras</Link>
              <Link href="/dashboard/installer">Instalação</Link>
            </div>
          </section>
        </div>

        <section className={styles.healthStrip}>
          <div>
            <span
              className={
                data.databaseReady
                  ? styles.healthDot
                  : styles.healthDotWarning
              }
            />
            <div>
              <strong>
                {data.databaseReady
                  ? "Sistema funcionando"
                  : "Verificação necessária"}
              </strong>
              <p>
                Banco {data.databaseReady ? "conectado" : "indisponível"} · {connectedSiteCount} local(is) conectado(s) · dados guardados por {data.retention.metadata_days} dias
              </p>
            </div>
          </div>

          <Link href="/dashboard/camera-health">
            Ver funcionamento das câmeras →
          </Link>
        </section>
      </section>
    </main>
  );
}


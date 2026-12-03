import { TutorialVideo } from "@/src/components/tutorial/tutorial-video";
import { IntegrationInstallerBanner } from "./integration-installer-banner";
import Link from "next/link";
import type {
  SetupCameraSummary,
  SiteSummary,
} from "@/src/lib/dashboard-data";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import {
  getCurrentOrganization,
} from "@/src/lib/dashboard-data";
import { getCameraProfileWorkspace } from "@/src/lib/camera-profile-data";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { createClient } from "@/src/lib/supabase/server";
import { InstallerPlatformActions } from "@/src/components/installer-platform-actions";
import { DashboardSidebar } from "./dashboard-sidebar";
import { SitePairingCode } from "./site-pairing-code";
import { DiscoveryPanel } from "./cameras/discovery/discovery-panel";
import { OnboardingCameraContext } from "./onboarding-camera-context";
import { getFirstRunStatusAction } from "./first-run-status";
import styles from "./first-run.module.css";
import { DualRouteChooser } from "./onboarding-dual-route/dual-route-chooser";
import { isOnboardingDualRouteEnabled } from "@/src/onboarding/dual-route/flag";
import { isCloudAssistedBackendActive } from "@/src/cloud-assisted/activation";
import { appConfig } from "@/src/lib/app-config";

type Props = {
  organizationName: string;
  userEmail: string | null;
  site: SiteSummary;
  cameras: SetupCameraSummary[];
  agentPaired: boolean;
  defaultCameraCount: number;
  stage: 1 | 2 | 3 | 4 | 5;
  message: string | null;
};

function trialDurationLabel(minutes: number) {
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "1 hora" : `${hours} horas`;
  }
  return `${minutes} minutos`;
}

export async function FirstRunSetup({
  organizationName,
  userEmail,
  site,
  cameras,
  agentPaired,
  defaultCameraCount,
  message,
}: Props) {
  const firstRun = await getFirstRunStatusAction();
  const phase = firstRun.phase;

  const phases = [
    { id: "connect", title: "Começar" },
    { id: "discover", title: "Preparar" },
    { id: "context", title: "Contexto" },
    { id: "commercial", title: "Ativar" },
  ] as const;

  const currentIndex = Math.max(
    0,
    phases.findIndex((item) => item.id === phase),
  );

  let context: {
    camera: {
      id: string;
      name: string;
      status: string;
      createdAt: string;
      setupNamedAt: string | null;
      sourceKind: "live_camera" | "local_recording";
    };
    workspace: Awaited<ReturnType<typeof getCameraProfileWorkspace>>;
    canManage: boolean;
    cameraIndex: number;
  } | null = null;

  let salesTrial: {
    durationMinutes: number;
    maxCameras: number;
    autonomous: boolean;
  } | null = null;

  if (phase === "context" && firstRun.firstCameraId) {
    const user = await requireAuthenticatedUser();
    const organization = await getCurrentOrganization(user.id);

    if (organization) {
      const admin = createAdminClient();
      const cameraId = firstRun.firstCameraId;

      const [cameraResult, workspace] = await Promise.all([
        admin
          .from("cameras")
          .select("id,name,status,source_kind,created_at,setup_named_at")
          .eq("id", cameraId)
          .eq("organization_id", organization.id)
          .maybeSingle(),
        getCameraProfileWorkspace(organization.id, cameraId),
      ]);

      if (cameraResult.data) {
        const row = cameraResult.data as {
          id: string;
          name: string;
          status: string | null;
          source_kind: string | null;
          created_at: string;
          setup_named_at: string | null;
        };

        context = {
          camera: {
            id: String(row.id),
            name: String(row.name),
            status: String(row.status ?? "pending"),
            createdAt: String(row.created_at),
            setupNamedAt: row.setup_named_at ? String(row.setup_named_at) : null,
            sourceKind:
              row.source_kind === "local_recording"
                ? "local_recording"
                : "live_camera",
          },
          workspace,
          canManage: ["owner", "admin"].includes(organization.role),
          cameraIndex: Math.max(
            1,
            cameras.findIndex((camera) => camera.id === cameraId) + 1,
          ),
        };
      }
    }
  }

  if (phase === "commercial") {
    const user = await requireAuthenticatedUser();
    const organization = await getCurrentOrganization(user.id);

    if (organization) {
      const admin = createAdminClient();
      const { data, error } = await admin
        .from("trial_runs")
        .select("duration_minutes,max_cameras,metadata,vip_project_id")
        .eq("organization_id", organization.id)
        .eq("trial_mode", "sales_assisted")
        .in("status", ["draft", "ready"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        console.error(
          "Falha ao identificar demonstração comercial no onboarding:",
          error.message,
        );
      } else if (data) {
        salesTrial = {
          durationMinutes: Number(data.duration_minutes ?? 60),
          maxCameras: Number(data.max_cameras ?? 6),
          autonomous: Boolean(!data.vip_project_id &&
            data.metadata &&
            typeof data.metadata === "object" &&
            !Array.isArray(data.metadata) &&
            (data.metadata as Record<string, unknown>).standardTrial === "multicamera_60m"),
        };
      }
    }
  }

  const dualRouteEnabled = isOnboardingDualRouteEnabled();

  // O teste com a câmera da loja é o caminho principal. Gravações são alternativas.
  // Mantemos os mesmos componentes de instalação, código e descoberta.
  const localComputerRoute = (
    <div className={styles.firstRunBody}>
      <div className={styles.firstRunHeading}>
        <span>PASSO 1 DE 4</span>
        <h2>Conecte sua primeira câmera e comece o teste grátis</h2>
        <p>
          Tem um computador Windows ou Linux na mesma rede das câmeras ou do
          gravador? Instale a MonitorIA nele para acompanhar sua loja. As 24 horas
          gratuitas só começam depois que a imagem estiver pronta e você confirmar.
        </p>
      </div>

      <div className={styles.connectOptionTitle}>
        <span>RECOMENDADO · TESTE COM CÂMERA AO VIVO</span>
        <h3>Vamos instalar e conectar sua câmera</h3>
        <p>
          Use o computador da loja para receber os acontecimentos reais, sem
          precisar enviar gravações manualmente.
        </p>
      </div>

      <div className={styles.connectGrid}>
        <div className={styles.connectMain}>
          <ol className={styles.firstRunInstructions}>
            <li>
              <span>1</span>
              <div>
                <strong>Instale a MonitorIA no computador da loja</strong>
                <p>
                  Ele deve estar conectado à mesma rede das câmeras, DVR ou NVR.
                </p>
              </div>
            </li>
            <li>
              <span>2</span>
              <div>
                <strong>Gere o código de conexão no painel</strong>
                <p>
                  Informe o código quando a MonitorIA instalada solicitar.
                  Ele vale 15 minutos e pode ser gerado novamente.
                </p>
              </div>
            </li>
            <li>
              <span>3</span>
              <div>
                <strong>Encontre uma câmera e confirme a primeira imagem</strong>
                <p>
                  Depois de validar a imagem, você poderá iniciar seu teste gratuito.
                  Mantenha o computador ligado durante o acompanhamento.
                </p>
              </div>
            </li>
          </ol>

          <div className={styles.networkNote}>
            <strong>Está acessando pelo celular?</strong> Abra ou compartilhe
            o link de instalação com o computador que ficará ligado na loja.
          </div>
        </div>

        <aside className={styles.connectAside}>
          <div className={styles.asideTitle}>
            <strong>1. Baixe a MonitorIA no computador da loja</strong>
            <span>Escolha a versão para o computador que ficará ligado às câmeras.</span>
          </div>
          <InstallerPlatformActions />

          <div className={styles.asideTitle}>
            <strong>2. Gere o código e conecte este local</strong>
            <span>O código é criado neste painel, não no instalador.</span>
          </div>
          <SitePairingCode />
        </aside>
      </div>

      <div className={styles.recordingStartCard}>
        <div>
          <span>ALTERNATIVA · SEM INSTALAÇÃO</span>
          <h3>Prefere experimentar com uma gravação?</h3>
          <p>
            Se não puder conectar sua câmera agora, envie um vídeo existente
            para conhecer a análise da IA. Isso não conecta uma câmera ao vivo.
            Você ainda poderá acessar o instalador depois.
          </p>
        </div>
        <Link href="/dashboard/recordings" className={styles.recordingLink}>
          Testar com uma gravação
        </Link>
      </div>

      {!dualRouteEnabled ? (
        <p className={styles.cloudSupportNote}>
          Não tem computador no local?{" "}
          <a href={appConfig.whatsappUrl} target="_blank" rel="noopener noreferrer">
            Converse com nossa equipe sobre outras formas de conexão
          </a>.
          A compatibilidade e possíveis custos adicionais são avaliados antes
          da contratação.
        </p>
      ) : null}
    </div>
  );

  // A feature flag mantém a rota assistida opcional, sem alterar o teste.
  // Backend assistido: as duas flags no ambiente autorizado. Senão, atendimento por WhatsApp.
  const cloudBackendEnabled =
    dualRouteEnabled && isCloudAssistedBackendActive();
  let canRequestAssisted = false;
  // Com pedido assistido ativo neste local, o computador da nuvem pareado pela
  // equipe não deve levar o cliente à busca local de câmeras (bloqueada para a nuvem).
  let assistedTracking = false;
  if (cloudBackendEnabled) {
    const user = await requireAuthenticatedUser();
    const organization = await getCurrentOrganization(user.id);
    canRequestAssisted = Boolean(organization && ["owner", "admin"].includes(organization.role));
    if (organization) {
      const sessionDb = await createClient();
      const { data, error } = await sessionDb
        .from("cloud_assisted_requests")
        .select("id")
        .eq("organization_id", organization.id)
        .eq("site_id", site.id)
        .neq("state", "incompativel")
        .limit(1)
        .maybeSingle();
      assistedTracking = !error && Boolean(data);
    }
  }

  return (
    <main className="dashboard-shell">
      <DashboardSidebar
        organizationName={organizationName}
        userEmail={userEmail}
        active="overview"
      />

      <section className={`dashboard-content ${styles.content}`}>
        <header className="dashboard-header">
          <div>
            <span className="dashboard-eyebrow">PRIMEIRO ACESSO</span>
            <h1>Vamos colocar a MonitorIA para funcionar</h1>
            <p>
              Local <strong>{site.name}</strong>.{" "}
              {phase === "connect" && !assistedTracking
                ? "Conecte sua câmera com um computador na mesma rede. Se precisar, há outras opções de teste e conexão."
                : "Continue sua configuração de onde parou. O teste só começa depois da sua confirmação."}
            </p>
          </div>
        </header>

        {(phase === "connect" || phase === "discover") && <TutorialVideo product="standard" compact />}
        <IntegrationInstallerBanner />

        {message ? <div className="dashboard-message">{message}</div> : null}

        <section className={styles.firstRunCard}>
          <div
            className={styles.firstRunProgress}
            style={{ gridTemplateColumns: "repeat(4, minmax(0, 1fr))" }}
            aria-label="Etapas do primeiro acesso"
          >
            {phases.map((item, index) => {
              const done = index < currentIndex || phase === "done";
              const current = index === currentIndex && phase !== "done";

              return (
                <article
                  key={item.id}
                  data-complete={done}
                  data-current={current}
                >
                  <span>{done ? "✓" : index + 1}</span>
                  <div>
                    <strong>{item.title}</strong>
                    <small>{done ? "Concluído" : current ? "Agora" : "Depois"}</small>
                  </div>
                </article>
              );
            })}
          </div>

          {phase === "connect" || assistedTracking ? (
            dualRouteEnabled ? (
              <DualRouteChooser
                initialRoute={assistedTracking ? "cloud_assisted" : null}
                localRoute={localComputerRoute}
                siteId={site.id}
                backendEnabled={cloudBackendEnabled}
                canRequest={canRequestAssisted}
                siteName={site.name}
                defaultCameraCount={defaultCameraCount}
                whatsappNumber={appConfig.whatsappNumber}
              />
            ) : (
              localComputerRoute
            )
          ) : null}

          {phase === "discover" && !assistedTracking ? (
            <div className={styles.firstRunBody}>
              <div className={styles.firstRunHeading}>
                <span>PASSO 2 DE 4</span>
                <h2>Agora vamos encontrar suas câmeras</h2>
                <p>
                  A busca acontece aqui mesmo. Se faltar alguma câmera, a
                  MonitorIA orienta o que testar antes de continuar.
                </p>
              </div>

              <DiscoveryPanel
                siteId={site?.id}
                onboarding
                hasAgent={agentPaired}
                defaultCameraCount={defaultCameraCount}
              />
            </div>
          ) : null}

          {phase === "context" ? (
            <div className={styles.firstRunBody}>
              <div className={styles.firstRunHeading}>
                <span>PASSO 3 DE 4</span>
                <h2>Nome e contexto da câmera</h2>
                <p>
                  Primeiro aguardamos uma imagem real. Depois você identifica a
                  câmera e configura o ambiente, as zonas e o que deve ser observado,
                  tudo sem sair do onboarding.
                </p>
              </div>

              {context ? (
                context.camera.sourceKind === "local_recording" ? (
                  <div className={styles.waitingBox}>
                    <div>
                      <strong>Continue com sua gravação</strong>
                      <p>
                        Abra Gravações para confirmar o ambiente e iniciar o teste.
                      </p>
                      <div className={styles.firstRunActions}>
                        <Link
                          href={`/dashboard/recordings?source=${context.camera.id}`}
                          className="panel-primary-action"
                        >
                          Continuar com a gravação
                        </Link>
                        <Link href="/dashboard/installer" className="panel-secondary-action">
                          Quero conectar minha câmera ao vivo
                        </Link>
                      </div>
                    </div>
                  </div>
                ) : (
                  <OnboardingCameraContext
                    camera={context.camera}
                    workspace={context.workspace}
                    canManage={context.canManage}
                    cameraIndex={context.cameraIndex}
                    cameraTotal={cameras.length}
                    hasAgent={agentPaired}
                    defaultCameraCount={defaultCameraCount}
                  />
                )
              ) : (
                <div className={styles.waitingBox}>
                  <span className={styles.waitingSpinner} aria-hidden="true" />
                  <div>
                    <strong>Preparando a câmera para configurar</strong>
                    <p>A página será atualizada assim que os dados estiverem disponíveis.</p>
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {phase === "commercial" && !assistedTracking ? (
            <div className={styles.firstRunBody}>
              <div className={styles.firstRunHeading}>
                <span>PASSO 4 DE 4</span>
                {salesTrial ? (
                  <>
                    <h2>Ative sua demonstração de {trialDurationLabel(salesTrial.durationMinutes)}</h2>
                    <p>
                      {salesTrial.autonomous
                        ? "Você escolheu o teste gratuito Standard com várias câmeras."
                        : "Seu convite comercial já está aplicado."} Escolha até{" "}
                      {salesTrial.maxCameras} câmera(s). O relógio só começa depois
                      que todas estiverem prontas e você confirmar.
                    </p>
                  </>
                ) : (
                  <>
                    <h2>Escolha como deseja começar</h2>
                    <p>
                      Escolha entre 24 horas com 1 câmera, 60 minutos com até 6 câmeras ou um plano. O teste só começa
                      quando você confirmar.
                    </p>
                  </>
                )}
              </div>
              <div className={styles.firstRunActions}>
                <Link
                  href={salesTrial ? "/dashboard/trial/sales" : "/dashboard/commercial-choice"}
                  className="panel-primary-action"
                >
                  {salesTrial
                    ? `Preparar demonstração de ${trialDurationLabel(salesTrial.durationMinutes)}`
                    : "Escolher teste ou plano"}
                </Link>
              </div>
            </div>
          ) : null}
        </section>
      </section>
    </main>
  );
}

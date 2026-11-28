import Link from "next/link";
import { ProtectDashboardCard } from "@/app/protect/ProtectDashboardCard";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization, getOrganizationSites } from "@/src/lib/dashboard-data";
import { getVipDashboardForOrganization } from "@/src/vip/dashboard";
import { getVipQaPreviewForOrganization } from "@/src/vip/qa-preview";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { salesTrialEventTypeLabel } from "@/src/lib/trial-results";
import overview from "@/app/dashboard/overview.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Visão geral VIP" };

function greeting(zone: string) {
  const hour = Number(new Intl.DateTimeFormat("pt-BR", {
    timeZone: zone, hour: "2-digit", hourCycle: "h23",
  }).format(new Date()));
  return hour < 12 ? "Bom dia" : hour < 18 ? "Boa tarde" : "Boa noite";
}
function eventTime(value: string, zone: string) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: zone, hour: "2-digit", minute: "2-digit",
  }).format(new Date(value));
}

export default async function VipDashboardPage() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");
  const data = await getVipDashboardForOrganization(organization.id);
  if (!data.projects.length) redirect("/vip/onboarding");

  // Real VIP users render the ACTUAL Standard dashboard, with gold theme.
  // No duplicated visual or functionality is maintained here.
  if (!data.projects.some(project => project.isPreview)) {
    redirect("/dashboard");
  }

  // Only the explicitly authorized 24h unpaid preview stays on this page.
  // Recheck the grant and organization at every request.
  const preview = await getVipQaPreviewForOrganization(organization.id);
  if (!preview || !["owner", "admin"].includes(organization.role)) redirect("/vip/closing");

  const admin = createAdminClient();
  const [sites, { data: trial, error: trialError }] = await Promise.all([
    getOrganizationSites(organization.id),
    admin.from("trial_runs").select("id").eq("organization_id", organization.id)
      .eq("vip_project_id", preview.projectId)
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (trialError) throw new Error("vip_preview_trial_unavailable");

  const zone = sites[0]?.timezone ?? "America/Sao_Paulo";
  const eventsResult = trial?.id ? await admin.from("events")
    .select("id,started_at,headline,primary_event_type")
    .eq("organization_id", organization.id).eq("trial_run_id", trial.id)
    .is("deleted_at", null).gt("expires_at", new Date().toISOString())
    .order("started_at", { ascending: false }).limit(6) : null;
  if (eventsResult?.error) throw new Error("vip_preview_events_unavailable");
  const recent = eventsResult?.data ?? [];
  const sample = data.projects[0];
  const cameraReady = data.activeCameras > 0;

  return (
    <section className={`dashboard-content ${overview.content}`} id="visao-geral">
      <header className="dashboard-header">
        <div>
          <span className="dashboard-eyebrow">VISÃO GERAL · {String(sites[0]?.name ?? "SEU LOCAL").toUpperCase()}</span>
          <h1>{greeting(zone)}. Veja o que importa agora.</h1>
          <p>
            Monitoramento visual da organização {organization.name}, sem misturar
            configurações técnicas com a rotina diária.
          </p>
        </div>
        <Link href="/vip/closing" className="back-link">Voltar ao pagamento →</Link>
      </header>

      <ProtectDashboardCard organizationId={organization.id} />

      <section className={overview.aiCard}>
        <div className={overview.aiCopy}>
          <span>PESQUISE DO SEU JEITO</span>
          <h2>Use a Pesquisa IA da MonitorIA ou conecte a IA que sua equipe já utiliza.</h2>
          <p>
            Pergunte o que aconteceu, compare períodos, encontre evidências e
            consulte a operação pela MonitorIA, ChatGPT, Claude ou Cursor.
          </p>
          <div className={overview.integrationChips}>
            <span>MonitorIA</span><span>ChatGPT</span><span>Claude</span>
            <span>Cursor</span><span>MCP</span>
          </div>
        </div>
        <div className={overview.aiActions}>
          <span className={overview.primaryAction} title="Disponível após ativação do contrato">
            Abrir Pesquisa IA após ativação
          </span>
          <span className={overview.secondaryAction} title="Disponível após ativação do contrato">
            Conectar minha própria IA
          </span>
        </div>
      </section>

      <div className={overview.metrics}>
        <article><span>Câmeras conectadas</span><strong>{data.activeCameras}</strong>
          <small>câmeras do piloto (não ativadas)</small></article>
        <article><span>Computadores online</span><strong>{data.agentsOnline}</strong>
          <small>sem ativação contratual</small></article>
        <article><span>Hoje</span><strong>{data.events24h}</strong>
          <small>acontecimentos registrados</small></article>
        <article><span>Plano atual</span><strong>{sample.planCode.replace(/^vip/i, "VIP ")}</strong>
          <small>prévia visual de contratação</small></article>
      </div>

      <div className={overview.mainGrid}>
        <section className={overview.timelineCard}>
          <div className={overview.sectionHeading}>
            <div><span>ACONTECIMENTOS RECENTES</span><h2>O que aconteceu</h2></div>
            <Link href="/vip/closing">Ver o resultado do piloto →</Link>
          </div>
          {recent.length ? (
            <div className={overview.eventList}>
              {recent.map(event => (
                <article key={event.id}>
                  <time>{eventTime(String(event.started_at), zone)}</time>
                  <div>
                    <strong>{String(event.headline ?? "Acontecimento registrado")}</strong>
                    <span>{salesTrialEventTypeLabel(String(event.primary_event_type ?? "other"))}</span>
                  </div>
                  <small>piloto</small>
                </article>
              ))}
            </div>
          ) : (
            <div className={overview.emptyState}>
              <strong>Nenhum acontecimento disponível nesta prévia</strong>
              <p>O histórico definitivo será acessível após a ativação.</p>
            </div>
          )}
        </section>
        <section className={overview.statusCard}>
          <div className={overview.sectionHeading}>
            <div><span>CÂMERAS E INSTALAÇÃO</span><h2>Conclua a configuração</h2></div>
            <span className={overview.pendingBadge}>Demonstração</span>
          </div>
          <div className={overview.steps}>
            <article data-complete="true">
              <span>✓</span><div><strong>Local cadastrado</strong>
                <p>{sites[0]?.name ?? "Local do piloto"} · {zone}</p></div>
            </article>
            <article data-complete={cameraReady}>
              <span>{cameraReady ? "✓" : "2"}</span>
              <div><strong>Câmeras do piloto</strong>
                <p>{data.activeCameras} câmera(s) configurada(s) na demonstração.</p></div>
            </article>
            <article data-complete="false">
              <span>3</span><div><strong>Ativação contratual</strong>
                <p>A visualização é temporária; o contrato e as câmeras ainda não foram ativados.</p></div>
            </article>
          </div>
          <div className={overview.cardActions}>
            <Link href={`/vip/dashboard/projects/${sample.id}`}>Visualizar projeto</Link>
            <Link href="/vip/closing">Concluir contratação</Link>
          </div>
        </section>
      </div>

      <section className={overview.healthStrip}>
        <div>
          <span className={overview.healthDotWarning} />
          <div><strong>Prévia visual do dashboard VIP</strong>
            <p>O contrato ainda não está ativo. As telas e métricas vêm do piloto, sem confirmar um Pix inexistente.</p></div>
        </div>
        <Link href="/vip/closing">Retornar ao fechamento →</Link>
      </section>
    </section>
  );
}

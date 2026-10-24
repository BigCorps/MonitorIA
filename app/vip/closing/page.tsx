import { PaymentGuarantee } from "@/src/components/commerce/functioning-guarantee";
import Link from "next/link";
import { redirect } from "next/navigation";
import { formatBrl } from "@/src/billing/pricing";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import {
  getSalesTrialResultsForOrganization,
  salesTrialEventTypeLabel,
} from "@/src/lib/trial-results";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getVipTrialLiveSnapshotByProject } from "@/src/vip/live";
import { getVipBillingSummary, getVipContractForProject } from "@/src/vip/proposal";
import { getVipPlanCatalog, getVipProjectForOrganization } from "@/src/vip/server";
import { VipAssistantPanel } from "@/app/vip/onboarding/vip-assistant-panel";
import { chooseVipPlanAction } from "./actions";
import { quoteVipPlan } from "@/src/vip/catalog";
import { getVipQaPreviewForOrganization } from "@/src/vip/qa-preview";
import { VIP_ONBOARDING_STEPS, vipProgressPercent, vipStepIndex } from "@/src/vip/onboarding";
import onboardingStyles from "@/app/vip/onboarding/vip-onboarding.module.css";
import { VipPaymentPanel } from "./vip-payment-panel";
import { CardPaymentOption } from "@/src/components/billing/card-payment-option";
import { cardBillingEnabled } from "@/src/lib/billing/infinitepay-card";
import styles from "./vip-closing.module.css";

export const metadata = { title: "Escolha seu plano VIP" };
export const dynamic = "force-dynamic";

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function firstValue(value: string | string[] | undefined) {
  return typeof value === "string" ? value : null;
}

function formatDate(value: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}

export default async function VipClosingPage({ searchParams }: Props) {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");

  const project = await getVipProjectForOrganization(organization.id);
  if (!project) redirect("/vip/access");

  if (
    ["lead", "invited", "project_setup", "installing", "calibrating",
      "ready_for_trial", "trial_running"].includes(project.status)
  ) {
    redirect("/vip/onboarding");
  }

  if (project.status === "active") redirect("/vip/dashboard");
  if (project.status === "cancelled") redirect("/vip/access");

  const [contract, results, live, plans, query] = await Promise.all([
    getVipContractForProject(project.id),
    getSalesTrialResultsForOrganization(organization.id),
    getVipTrialLiveSnapshotByProject(project.id),
    getVipPlanCatalog(),
    searchParams,
  ]);

  const [billing, qaPreview] = await Promise.all([
    getVipBillingSummary(contract),
    getVipQaPreviewForOrganization(organization.id),
  ]);
  const admin = createAdminClient();

  if (
    contract?.status === "paid_pending_activation" &&
    billing.invoice?.status === "paid"
  ) {
    const { data: activation, error: activationError } = await admin.rpc(
      "activate_paid_vip_contract_v1",
      {
        p_contract_id: contract.id,
        p_actor_user_id: user.id,
      },
    );

    const activationRow =
      activation && typeof activation === "object" && !Array.isArray(activation)
        ? (activation as Record<string, unknown>)
        : {};

    if (!activationError && activationRow.success === true) {
      redirect("/vip/dashboard?message=Ambiente+VIP+ativado");
    }
  }
  const canManage = ["owner", "admin"].includes(organization.role);
  const canPreview = canManage && qaPreview?.projectId === project.id;
  const selectedPlan = plans.find((item) => item.code === (contract?.planCode ?? project.selectedPlanCode)) ?? null;
  const progress = vipProgressPercent(project.status);
  const stepIndex = vipStepIndex(project.status);

  const message = firstValue(query.message);
  const error = firstValue(query.error);
  const assistantRemaining = live?.assistantRemaining ?? 0;

  return (
    <main className={styles.page}>
      <header className={styles.topbar}>
        <Link href="/vip/closing" className={styles.brand}>
          Monitor<span>IA</span><b>VIP</b>
        </Link>
        <div>
          <span>{organization.name}</span>
          <strong>{selectedPlan?.displayName ?? "MonitorIA VIP"}</strong>
          <form action="/auth/signout" method="post">
            <button className={styles.switchAccount} type="submit">
              Sair / trocar conta
            </button>
          </form>
        </div>
      </header>


      <section className={styles.shell}>
        <section className={styles.content}>
          <span className={styles.eyebrow}>IMPLANTAÇÃO ACOMPANHADA · MONITORIA VIP</span>
          <section className={onboardingStyles.progressCard} aria-label="Progresso da implantação VIP">
            <div className={onboardingStyles.progressHeading}>
              <div><span>PROGRESSO DA IMPLANTAÇÃO</span><strong>{progress}%</strong></div>
              <div className={onboardingStyles.progressTrack}><i style={{ width: `${progress}%` }} /></div>
            </div>
            <div className={onboardingStyles.steps}>
              {VIP_ONBOARDING_STEPS.map((step, index) => (
                <div key={step.id}
                  data-current={index === stepIndex}
                  data-complete={index < stepIndex || project.status === "active"}>
                  <span>{index < stepIndex ? "✓" : index + 1}</span>
                  <small>{step.label}</small>
                </div>
              ))}
            </div>
          </section>

          {message ? <div className={styles.success}>{message}</div> : null}
          {error ? <div className={styles.error}>{error}</div> : null}

          {canPreview && qaPreview ? (
            <section className={styles.qaPreview} aria-label="Etapa 9 de demonstração">
              <span>ETAPA 9 · ATIVAÇÃO EM MODO DE TESTE</span>
              <h2>Confira a experiência VIP depois do pagamento</h2>
              <p>
                Acesso de demonstração disponível até {formatDate(qaPreview.expiresAt)}.
                Você pode conferir a etapa final e o dashboard sem pagar agora.
                A fatura {qaPreview.invoiceNumber} continua em aberto, não há
                assinatura ativa nem renovação automática.
              </p>
              <Link href="/vip/dashboard" className={styles.qaPreviewAction}>
                Visualizar etapa 9 e dashboard VIP →
              </Link>
            </section>
          ) : null}

          {project.status === "payment_pending" && contract ? (
            <section className={styles.contractPanel}>
              <div className={styles.contractHeader}>
                <div>
                  <span>PLANO CONTRATADO</span>
                  <h2>
                    {selectedPlan?.displayName ?? contract.planCode} ·{" "}
                    {contract.billingCycle === "annual" ? "Anual" : "Mensal"}
                  </h2>
                  <p>
                    {contract.contractedCameraCount} câmeras previstas ·{" "}
                    {contract.includedCameras} incluídas ·{" "}
                    {contract.excessCameraCount} excedente(s)
                  </p>
                </div>
                <strong>{formatBrl(contract.initialInvoiceTotalCents)}</strong>
              </div>

              {contract.billingCycle === "annual" &&
              contract.excessCameraCount > 0 ? (
                <div className={styles.excessNote}>
                  A base anual é pré-paga. Os {contract.excessCameraCount} excedentes
                  atuais custam{" "}
                  <strong>
                    {formatBrl(
                      contract.excessCameraCount *
                        contract.excessCameraMonthlyCents,
                    )}/mês
                  </strong>{" "}
                  e serão recalculados mensalmente conforme a quantidade ativa.
                </div>
              ) : null}

              {contract.status === "paid_pending_activation" ||
              billing.invoice?.status === "paid" ? (
                <div className={styles.activationPending}>
                  <div>✓</div>
                  <span>PAGAMENTO CONFIRMADO</span>
                  <h3>Seu ambiente VIP está pronto para a etapa de ativação.</h3>
                  <p>
                    A contratação está paga. O próximo passo libera os
                    entitlements VIP e o dashboard definitivo sem refazer a
                    configuração do piloto.
                  </p>
                </div>
              ) : billing.invoice ? (
                <>
                  <PaymentGuarantee billingCycle={contract.billingCycle} />
                   {cardBillingEnabled() ? (
                    <CardPaymentOption invoiceId={billing.invoice.id}
                      invoiceStatus={billing.invoice.status}
                      canManage={canManage} vip />
                  ) : null}
                <VipPaymentPanel
                  invoiceId={billing.invoice.id}
                  invoiceNumber={billing.invoice.invoiceNumber}
                  invoiceStatus={billing.invoice.status}
                  totalCents={billing.invoice.totalCents}
                  initialPayment={billing.payment}
                  canManage={canManage}
                />
                </>
              ) : (
                <div className={styles.error}>
                  Seu plano foi selecionado, mas a fatura ainda não pôde ser carregada.
                </div>
              )}
            </section>
          ) : null}

          <section className={styles.hero}>
            <div>
              <span>PROVA DE VALOR · DADOS REAIS DO PILOTO</span>
              <h2>O que a MonitorIA conseguiu estruturar em 60 minutos</h2>
              <p>
                Este resumo usa somente o que foi registrado nas câmeras
                selecionadas. Itens marcados para revisão continuam exigindo
                conferência humana.
              </p>
            </div>
            <div className={styles.heroMeta}>
              <small>CAPTURA</small>
              <strong>
                {results?.captureStartedAt
                  ? formatDate(results.captureStartedAt)
                  : "Concluída"}
              </strong>
              <span>
                {results?.captureEndsAt
                  ? `até ${formatDate(results.captureEndsAt)}`
                  : "piloto VIP"}
              </span>
            </div>
          </section>

          <section className={styles.metrics}>
            <article>
              <span>CÂMERAS</span>
              <strong>{results?.cameraCount ?? live?.cameraCount ?? 0}</strong>
              <small>participaram do piloto</small>
            </article>
            <article>
              <span>ACONTECIMENTOS</span>
              <strong>{results?.eventCount ?? live?.eventCount ?? 0}</strong>
              <small>eventos estruturados</small>
            </article>
            <article>
              <span>VÍDEOS</span>
              <strong>{results?.clipCount ?? 0}</strong>
              <small>evidências preservadas</small>
            </article>
            <article>
              <span>CONTINUIDADES</span>
              <strong>{results?.continuationCount ?? 0}</strong>
              <small>sequências reconhecidas</small>
            </article>
            <article>
              <span>REVISÃO</span>
              <strong>{results?.reviewCount ?? 0}</strong>
              <small>itens para conferência</small>
            </article>
          </section>

          {results?.topEventTypes.length ? (
            <section className={styles.proofPanel}>
              <div className={styles.panelHeading}>
                <span>DESTAQUES DO PILOTO</span>
                <h3>Tipos de acontecimentos mais frequentes</h3>
              </div>
              <div className={styles.typeGrid}>
                {results.topEventTypes.map((item) => (
                  <div key={item.type}>
                    <strong>{item.count}</strong>
                    <span>{salesTrialEventTypeLabel(item.type)}</span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {assistantRemaining > 0 ? (
            <section className={styles.assistantWrap}>
              <div className={styles.sectionIntro}>
                <span>PESQUISA IA</span>
                <h3>Ainda dá para explorar o que foi capturado</h3>
                <p>
                  Enquanto o período de exploração estiver ativo, as perguntas
                  continuam consultando apenas os dados já registrados no piloto.
                </p>
              </div>
              <VipAssistantPanel
                initialRemaining={assistantRemaining}
                trialFinished
              />
            </section>
          ) : null}

          {!contract && ["trial_completed", "proposal"].includes(project.status) ? (
            <section className={styles.plansPanel} aria-label="Planos e contratação da MonitorIA VIP">
              <div className={styles.plansHeading}>
                <span>ETAPA 7 · ESCOLHA SEU PLANO</span>
                <h1>Seu teste terminou. Escolha a MonitorIA VIP ideal para sua operação.</h1>
                <p>O piloto está salvo. Escolha um dos planos oficiais e a periodicidade; a cobrança Pix aparece aqui mesmo, sem esperar uma proposta do vendedor.</p>
                <small>Quantidade prevista: <strong>{project.expectedCameraCount} câmeras</strong>. Os valores são calculados pelo servidor com o catálogo oficial.</small>
              </div>
              <div className={styles.plansGrid}>
                {plans.map((item) => {
                  const monthly = quoteVipPlan(item, project.expectedCameraCount, "monthly");
                  const annual = quoteVipPlan(item, project.expectedCameraCount, "annual");
                  const monthlyTotal = monthly.baseContractCents + monthly.excessMonthlyTotalCents;
                  const annualInitial = annual.baseContractCents + annual.excessMonthlyTotalCents;
                  return (
                    <article key={item.code} className={styles.planCard} data-selected={item.code === project.selectedPlanCode}>
                      <span>{item.displayName}</span>
                      <p>{item.shortDescription}</p>
                      <div className={styles.planCameraCount}>{item.includedCameras} câmeras incluídas
                        {monthly.excessCameras > 0 ? <small> + {monthly.excessCameras} excedente(s) para sua quantidade</small> : null}
                      </div>
                      <div className={styles.planChoice}>
                        <span>MENSAL</span>
                        <strong>{formatBrl(monthlyTotal)}<small>/mês</small></strong>
                        {monthly.excessCameras > 0 ? <small>Inclui {formatBrl(monthly.excessMonthlyTotalCents)}/mês pelos excedentes.</small> : <small>Sem excedentes na quantidade prevista.</small>}
                        <PaymentGuarantee />
                         <form action={chooseVipPlanAction}>
                          <input type="hidden" name="plan_code" value={item.code} />
                          <input type="hidden" name="billing_cycle" value="monthly" />
                          <button type="submit" disabled={!canManage}>Contratar mensal</button>
                        </form>
                      </div>
                      <div className={styles.planChoice}>
                        <span>ANUAL</span>
                        <strong>{formatBrl(annualInitial)}<small> no Pix inicial</small></strong>
                        <small>{annual.excessCameras > 0
                          ? `Base anual + 1º mês de ${annual.excessCameras} excedente(s); excedentes seguintes cobrados mensalmente.`
                          : "Base anual pré-paga. Sem excedentes na quantidade prevista."}</small>
                        <PaymentGuarantee billingCycle="annual" />
                         <form action={chooseVipPlanAction}>
                          <input type="hidden" name="plan_code" value={item.code} />
                          <input type="hidden" name="billing_cycle" value="annual" />
                          <button type="submit" disabled={!canManage}>Contratar anual</button>
                        </form>
                      </div>
                    </article>
                  );
                })}
              </div>
              {!canManage ? <p className={styles.permissionNote}>Peça ao proprietário ou administrador da organização para concluir a contratação.</p> : null}
              <p className={styles.plansFootnote}>Todos os pacotes VIP utilizam o modo Detalhado. A contratação preserva as câmeras e os perfis configurados no piloto. Nenhuma cobrança é gerada antes da sua escolha.</p>
            </section>
          ) : null}

        </section>
      </section>
    </main>
  );
}

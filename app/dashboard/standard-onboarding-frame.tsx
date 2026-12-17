import Link from "next/link";
import { OnboardingSteps } from "@/src/components/onboarding-steps";
import { appConfig } from "@/src/lib/app-config";
import type { StandardOnboardingState } from "@/src/lib/standard-onboarding-state";
import "./standard-onboarding-frame.css";

export function StandardOnboardingFrame({
  children,
  organizationName,
  pathname,
  state,
}: {
  children: React.ReactNode;
  organizationName: string;
  pathname: string;
  state: StandardOnboardingState;
}) {
  const trialLink = state.trialMode === "sales_assisted"
    ? "/dashboard/trial/sales" : "/dashboard/trial";
  const sections = [
    { key: "prepare", label: "Preparar", href: "/dashboard" },
    { key: "trial", label: "Teste", href: state.trialStatus ? trialLink : "/dashboard/commercial-choice" },
    { key: "results", label: "Resultados", href: state.trialMode === "sales_assisted" ? "/dashboard/trial/results" : trialLink },
    { key: "plans", label: "Planos", href: "/dashboard/plans" },
    { key: "payment", label: "Pagamento", href: "/dashboard/billing" },
  ] as const;
  // A etapa da jornada segue o estado real do trial, mesmo quando o
  // cliente abre Perfil ou outra página auxiliar durante o teste.
  const testRunning = state.trialStatus === "running";
  const testFinished = ["capture_completed", "exploration", "expired", "purged", "converted"]
    .includes(state.trialStatus ?? "");
  const active = pathname.includes("/billing") ? 4
    : pathname.includes("/plans") ? 3
    : pathname.includes("/results") || pathname.includes("/events") || pathname.includes("/search") ? 2
    : pathname.includes("/trial") ? 1
    : testFinished ? 2 : testRunning ? 1 : 0;
  const showReturnToTest = testRunning && !pathname.startsWith("/dashboard/trial");

  return (
    <div className="standard-onboarding-shell">
      <header className="standard-onboarding-header">
        <Link href="/dashboard" className="standard-onboarding-brand" aria-label="MonitorIA Standard">
          Monitor<span>IA</span> <small>STANDARD</small>
        </Link>
        <div className="standard-onboarding-account">
          <span>{organizationName}</span>
          <Link href="/dashboard/integrations" aria-current={pathname === "/dashboard/integrations" ? "page" : undefined}>Integrações</Link>
          <a href={appConfig.whatsappUrl} target="_blank" rel="noopener noreferrer">WhatsApp</a>
          <button type="button" data-monitoria-support-open="monitoria">Suporte</button>
          <form action="/auth/signout" method="post"><button type="submit">Sair</button></form>
        </div>
      </header>
      <OnboardingSteps className="standard-onboarding-progress" label="Progresso do onboarding Standard"
        steps={sections} current={active} link={(href, contents, attributes, key) =>
          <Link href={href} key={key} {...attributes}>{contents}</Link>} />
      {showReturnToTest ? (
        <div className="standard-onboarding-test-banner" role="status">
          <span>Seu teste está em andamento. A câmera continua sendo analisada enquanto você navega pelo painel.</span>
          <Link href={trialLink}>Acompanhar meu teste</Link>
        </div>
      ) : null}
      <div className="standard-onboarding-workspace">{children}</div>
    </div>
  );
}

import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getVipProjectForOrganization } from "@/src/vip/server";
import { getVipQaPreviewForOrganization } from "@/src/vip/qa-preview";
import { getOrganizationSourceContext } from "@/src/lib/source-context";
import { EMPTY_SOURCE_CONTEXT } from "@/src/lib/source-mode";
import { DashboardSourceProvider } from "@/app/dashboard/dashboard-source-context";
import { DashboardSidebarClient } from "@/app/dashboard/dashboard-sidebar-client";
import { isInternalOperatorEmail } from "@/src/lib/internal-operator";
import { protectDashboardLink } from "@/app/protect/commercial";
import "./vip-shared-theme.css";
import styles from "./vip-dashboard.module.css";

export const metadata = {
  title: "MonitorIA VIP",
  robots: { index: false, follow: false, noarchive: true },
};

export default async function VipDashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");

  const admin = createAdminClient();
  const [{ count, error }, preview] = await Promise.all([
    admin.from("vip_projects").select("id", { count: "exact", head: true }).eq("organization_id", organization.id).eq("status", "active"),
    getVipQaPreviewForOrganization(organization.id),
  ]);
  const eligiblePreview = !count && ["owner", "admin"].includes(organization.role) ? preview : null;
  if (error) throw new Error(`vip_active_projects_unavailable:${error.message}`);

  if (!count && !eligiblePreview) {
    const current = await getVipProjectForOrganization(organization.id);
    if (!current) redirect("/vip/access");
    if (["trial_completed", "proposal", "payment_pending"].includes(current.status)) redirect("/vip/closing");
    if (current.status !== "cancelled") redirect("/vip/onboarding");
    redirect("/vip/access");
  }

  const sourceContext = await getOrganizationSourceContext(organization.id).catch(() => EMPTY_SOURCE_CONTEXT);
  return (
    <DashboardSourceProvider value={sourceContext}>
      <main className="dashboard-shell vip-dashboard-shell" data-dashboard-variant="vip">
        <DashboardSidebarClient
          organizationName={organization.name}
          userEmail={user.email ?? null}
          organizationRole={organization.role}
          isInternalOperator={isInternalOperatorEmail(user.email) && !eligiblePreview}
          active="overview"
          variant="vip"
          preview={Boolean(eligiblePreview)}
          protectLink={await protectDashboardLink(organization.id)}
        />
        <section className={styles.main}>
        {eligiblePreview ? (
          <div className={styles.qaBanner} role="status">
            <strong>PRÉVIA VIP · SEM PAGAMENTO</strong>
            <span>
              Acesso temporário para conferir o dashboard e o fim do onboarding,
              válido até {new Intl.DateTimeFormat("pt-BR", {
                dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
              }).format(new Date(eligiblePreview.expiresAt))}.
              A fatura {eligiblePreview.invoiceNumber} permanece aberta. Nenhuma ativação
              de câmeras ou renovação automática foi realizada.
            </span>
            <Link href="/vip/closing">Voltar ao pagamento</Link>
          </div>
        ) : null}
        {children}
        </section>
      </main>
    </DashboardSourceProvider>
  );
}

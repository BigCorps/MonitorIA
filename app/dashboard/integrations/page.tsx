import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { DashboardSidebar } from "../dashboard-sidebar";
import { IntegrationRequestForm } from "./integration-request-form";
import styles from "./integration-request.module.css";
import { PdvLegalPilotCard } from "./pdv-legal-pilot-card";
import { PdvOfficialBranchCard } from "./pdv-official-branch-card";
import { VmpayCard } from "./vmpay-card";
import { SalesSetupCards } from "./sales-setup-cards";
import { IntegrationInstallerBanner } from "../integration-installer-banner";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { SalesFileDiagnostic } from "./sales-file-diagnostic";
import {OniiDailyUpload} from "./onii-daily-upload";
import fileStyles from "./sales-file-diagnostic.module.css";

export const metadata = { title: "Integrações" };
export const dynamic = "force-dynamic";

export default async function IntegrationsPage() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");

  const canManage = ["owner", "admin"].includes(organization.role);
  const csvRequests = canManage ? await createAdminClient().from("integration_requests")
    .select("status,created_at,other_system")
    .eq("organization_id", organization.id)
    .eq("version_notes", "csv_sales_diagnostic/v1")
    .order("created_at", { ascending: false }).limit(1) : null;
  const oniiResult=canManage?await createAdminClient().from("agent_pdv_modules").select("id,config").eq("organization_id",organization.id).eq("provider","onii").eq("enabled",true).eq("paused",false).not("activated_at","is",null).limit(32):null;
  const dailyModules=(oniiResult?.data??[]).filter(m=>m.config?.kind==="onii_daily_file_v1"&&typeof m.config.exportStore==="string").map(m=>({id:String(m.id),label:String(m.config.exportStore)}));
  const csvRequest = csvRequests && !csvRequests.error ? csvRequests.data?.[0] : null;

  return (
    <main className="dashboard-shell">
      <DashboardSidebar
        organizationName={organization.name}
        userEmail={user.email}
        active="integrations"
      />

      <section className="dashboard-content">
        <header className="dashboard-header">
          <div>
            <span className="dashboard-eyebrow">INTEGRAÇÕES</span>
            <h1>Conecte a MonitorIA à sua operação</h1>
            <p>
              Use assistentes de IA que sua equipe já conhece ou solicite uma
              avaliação para cruzar as câmeras com PDVs, delivery, ERPs e
              plataformas de mercados autônomos.
            </p>
          </div>
        </header>

        <IntegrationInstallerBanner />
        <PdvLegalPilotCard organizationId={organization.id} userId={user.id} canManage={["owner", "admin"].includes(organization.role)} />
        <PdvOfficialBranchCard organizationId={organization.id} userId={user.id} />
        {canManage ? <VmpayCard organizationId={organization.id} userId={user.id} /> : null}
        {canManage ? <SalesSetupCards organizationId={organization.id} userId={user.id} /> : null}


        <section className={styles.integrationHub}>
          <article className={styles.hubCard}>
            <div className={styles.hubIcon} aria-hidden="true">↗</div>
            <div>
              <span>IA E ASSISTENTES</span>
              <h2>ChatGPT, Claude, Cursor e outros clientes MCP</h2>
              <p>
                A área MCP existente continua separada e intacta. Use-a para
                conectar, diagnosticar e revogar acessos dos seus assistentes.
              </p>
            </div>
            <Link href="/dashboard/profile/mcp-connections">
              Abrir conexões MCP
            </Link>
          </article>

          <article className={styles.hubCard}>
            <div className={styles.hubIcon} aria-hidden="true">◎</div>
            <div>
              <span>SISTEMAS DA OPERAÇÃO</span>
              <h2>PDV, delivery, ERP e mercado autônomo</h2>
              <p>
                Solicite a avaliação de sistemas que possam fornecer vendas,
                pedidos, cancelamentos e outros registros para conciliação com
                os acontecimentos observados pelas câmeras.
              </p>
            </div>
            <a href="#solicitar-integracao">Solicitar avaliação</a>
          </article>
        </section>

        {canManage ? <>
          <SalesFileDiagnostic previous={csvRequest ? {status:String(csvRequest.status),provider:String(csvRequest.other_system??""),createdAt:String(csvRequest.created_at)} : null} />
          <section className={fileStyles.card} aria-labelledby="daily-sales-title">
            <h2 id="daily-sales-title">Carregamento diário de vendas</h2>
            {dailyModules.length?<OniiDailyUpload modules={dailyModules}/>:<>
            <p className={fileStyles.pending}>Aguardando validação da integração</p>
            <p>Após validarmos o arquivo inicial e os vínculos das câmeras, esta área será liberada para enviar os relatórios de vendas em CSV ou Excel (.xlsx).</p>
            <button type="button" className={fileStyles.primary} disabled>Carregar relatório</button>
            </>}
          </section>
        </> : null}

        <section className={styles.lossPreview}>
          <div>
            <span>PREVENÇÃO DE PERDAS · EM EXPANSÃO</span>
            <h2>O que aconteceu × o que foi registrado</h2>
            <p>
              A MonitorIA pode evoluir a análise das câmeras cruzando
              acontecimentos visuais com vendas, pedidos, cancelamentos e outros
              registros do sistema que sua empresa já utiliza — sem exigir a
              troca do PDV.
            </p>
          </div>
          <div className={styles.lossFlow} aria-label="Exemplos de conciliação">
            <span>Câmera + venda registrada</span>
            <span>Divergência + horário</span>
            <span>Relatório + evidência visual</span>
          </div>
        </section>

        <IntegrationRequestForm />
      </section>
    </main>
  );
}

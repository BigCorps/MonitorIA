import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { loadPdvMonitoringSales } from "@/src/pdv-legal/monitoring-sales";
import { loadLocalPdvBindings } from "@/src/lib/pdv-module-sales-data";
import { DashboardSidebar } from "../dashboard-sidebar";
import { IntegrationRequestForm } from "./integration-request-form";
import styles from "./integration-request.module.css";
import { PdvLegalPilotCard } from "./pdv-legal-pilot-card";
import { PdvOfficialBranchCard } from "./pdv-official-branch-card";
import { IntegrationInstallerBanner } from "../integration-installer-banner";
import { SalesFileDiagnostic } from "./sales-file-diagnostic";
import { SalesFileDailyUpload } from "./sales-file-daily-upload";
import { loadDailyFileUploadModules } from "@/src/lib/sales-file-upload-data";

export const metadata = { title: "Integrações" };
export const dynamic = "force-dynamic";

export default async function IntegrationsPage() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");
  const canManage = ["owner", "admin"].includes(organization.role);
  const admin = createAdminClient();
  const now = new Date();
  // Use the same authorization/binding rules as Acontecimentos, not recent sales.
  // No credentials, fiscal history or changes to camera configuration.
  const [legal, cameras] = await Promise.all([
    loadPdvMonitoringSales({organizationId:organization.id,scopeOnly:true,
      fromIso:new Date(now.getTime()-3600_000).toISOString(),toIso:now.toISOString()}),
    admin.from("cameras").select("id,site_id").eq("organization_id",organization.id).limit(501),
  ]);
  const cameraIds = !cameras.error && cameras.data && cameras.data.length<=500
    ? cameras.data.map(c=>String(c.id)) : [];
  const local = await loadLocalPdvBindings({organizationId:organization.id,cameraIds});
  const connected = legal.connected || local.length>0;
  const fileUpload = await loadDailyFileUploadModules({actorId:user.id,organizationId:organization.id,role:organization.role});
  const fileConfigured = fileUpload.configured || fileUpload.state==="unavailable";
  const csvRequests = !connected && !fileConfigured && canManage ? await admin.from("integration_requests")
    .select("id,status,created_at,other_system").eq("organization_id",organization.id)
    .eq("version_notes","csv_sales_diagnostic/v1").order("created_at",{ascending:false}).limit(1) : null;
  const csvRequest = csvRequests && !csvRequests.error ? csvRequests.data?.[0] : null;
  const dedicated = new Set([...(legal.cameraIds??[]),...local.map(b=>b.cameraId)]);

  return (
    <main className="dashboard-shell">
      <DashboardSidebar organizationName={organization.name} userEmail={user.email} active="integrations" />
      <section className="dashboard-content">
        <header className="dashboard-header">
          <div>
            <span className="dashboard-eyebrow">INTEGRAÇÕES</span>
            <h1>Integrações</h1>
            <p>Acompanhe as conexões da sua empresa, configure sistemas de vendas e conecte seus assistentes de IA.</p>
          </div>
        </header>

        <section className={styles.integrationHub}>
          <article className={styles.hubCard}>
            <div className={styles.hubIcon} aria-hidden="true">↗</div>
            <div>
              <h2>Assistentes de IA (MCP)</h2>
              <p>Conecte e gerencie os acessos do ChatGPT, Claude, Cursor e outros assistentes compatíveis.</p>
            </div>
            <Link href="/dashboard/profile/mcp-connections">Gerenciar conexões MCP</Link>
          </article>
        </section>

        {connected && <section className={styles.pdvPilot} aria-labelledby="active-integrations">
          <div className={styles.pdvPilotHead}>
            <div><h2 id="active-integrations">Integrações de vendas conectadas</h2></div>
            <span className={styles.connectedStatus}>Conectada</span>
          </div>
          {legal.connected && <p><strong>PDV Legal</strong> · {legal.cameraIds?.length??0} câmera(s) vinculada(s)</p>}
          {local.length>0 && <p><strong>PDV local</strong> · {new Set(local.map(b=>b.cameraId)).size} câmera(s) vinculada(s)</p>}
          <p>{dedicated.size} câmera(s) dedicada(s) às vendas. A disponibilidade de vídeos e análises é exibida em Acontecimentos.</p>
          <Link className={styles.integrationLink} href="/dashboard/events">Acompanhar vendas</Link>
        </section>}

        <PdvLegalPilotCard organizationId={organization.id} userId={user.id} canManage={canManage} />
        <PdvOfficialBranchCard organizationId={organization.id} userId={user.id} />

        {fileUpload.modules.length>0 && <SalesFileDailyUpload modules={fileUpload.modules} />}
        {fileConfigured && !fileUpload.modules.length && canManage && <section className={styles.pdvPilot}>
          <h2>Carregamento diário de vendas</h2>
          <p>{fileUpload.state==="unavailable"?"Não foi possível verificar a configuração da integração. Tente novamente mais tarde.":"Aguardando liberação do carregamento diário para sua integração."}</p>
        </section>}
        {!connected && !fileConfigured && canManage && <SalesFileDiagnostic previous={csvRequest ? {status:String(csvRequest.status),provider:String(csvRequest.other_system??""),createdAt:String(csvRequest.created_at)} : null} />}
        {!connected && !fileConfigured && <details className={styles.integrationDetails}>
          <summary>Solicitar avaliação de outro sistema (API, PDV, ERP ou delivery)</summary>
          <IntegrationRequestForm />
        </details>}

        <IntegrationInstallerBanner />


      </section>
    </main>
  );
}

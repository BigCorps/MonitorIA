import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { DashboardSidebar } from "../dashboard-sidebar";
import { AvisosPushPanel } from "./push-panel";

export const metadata = { title: "Avisos", robots: { index: false, follow: false, noarchive: true } };
export const dynamic = "force-dynamic";

export default async function AvisosPage() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");
  return <main className="dashboard-shell">
    <DashboardSidebar organizationName={organization.name} userEmail={user.email} active="avisos" />
    <section className="dashboard-content">
      <header className="dashboard-header"><div>
        <span className="dashboard-eyebrow">AVISOS</span>
        <h1>Avisos da sua operação</h1>
        <p>Prepare este navegador para receber avisos com acesso seguro ao MonitorIA.</p>
      </div></header>
      <AvisosPushPanel />
    </section>
  </main>;
}

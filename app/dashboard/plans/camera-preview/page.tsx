import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createClient } from "@/src/lib/supabase/server";
import { commercialPreviewForOrganization } from "@/src/billing/preview-entitlements";
import { DashboardSidebar } from "../../dashboard-sidebar";
import { CameraRightsPreview } from "./camera-rights-preview";
import styles from "../../avisos/avisos.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Recursos por câmera", robots: { index: false, follow: false } };

export default async function CameraRightsPage() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization || !["owner", "admin"].includes(organization.role) || !await commercialPreviewForOrganization(organization.id)) notFound();
  const db = await createClient();
  const { data, error } = await db.from("cameras").select("id,name")
    .eq("organization_id", organization.id).eq("source_kind", "live_camera").order("name").limit(999);
  return <main className="dashboard-shell">
    <DashboardSidebar organizationName={organization.name} userEmail={user.email} active="plans" />
    <section className={`dashboard-content ${styles.avisosScope}`}>
      <header className="dashboard-header"><div><span className="dashboard-eyebrow">PRÉVIA COMERCIAL</span>
        <h1>Planos e recursos por câmera</h1>
        <p>Compare as opções sem alterar seu contrato, monitoramento ou cobrança.</p></div>
        <Link href="/dashboard/avisos" className="panel-secondary-action">Voltar para Avisos</Link></header>
      {error ? <p role="status">Não foi possível carregar suas câmeras.</p> : <CameraRightsPreview cameras={data ?? []} />}
    </section>
  </main>;
}

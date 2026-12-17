import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { mediaCategories, mediaVariants, mediaFilename, mediaAsset } from "@/src/lib/media-kit";
import { DashboardSidebar } from "../dashboard-sidebar";
import { DashboardSectionTabs } from "../dashboard-section-tabs";
import styles from "./media.module.css";

export const metadata = { title: "Mídia" };
export const dynamic = "force-dynamic";

export default async function MediaPage() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");

  let access: "allowed" | "locked" | "unavailable" = "unavailable";
  try {
    const result = await createAdminClient().rpc("monitoria_media_access", {
      p_user: user.id, p_org: organization.id,
    });
    if (!result.error && typeof result.data === "boolean") {
      access = result.data ? "allowed" : "locked";
    }
  } catch {
    // Fail closed: an unavailable payment check must never enable downloads.
  }

  return (
    <main className="dashboard-shell">
      <DashboardSidebar organizationName={organization.name} userEmail={user.email} active="profile" />
      <section className={`dashboard-content ${styles.content}`}>
        <header className="dashboard-header">
          <div>
            <h1>Mídia</h1>
            <p>Baixe e imprima as sinalizações oficiais da MonitorIA para seu estabelecimento.</p>
          </div>
        </header>
        <DashboardSectionTabs group="settings" />
        {access === "allowed" ? (
          <>
            <section className={styles.info}>
              <h2>Kit de sinalização</h2>
              <p>Escolha A4 para impressão em folha comum (21 × 29,7 cm) ou A3 para sinalizações maiores (29,7 × 42 cm). Todas as versões estão prontas para impressão em PDF.</p>
            </section>
            <div className={styles.grid}>
              {mediaCategories.map(category => (
                <article key={category.id} className={styles.card}>
                  <h2>{category.title}</h2>
                  <p>{category.description}</p>
                  <div className={styles.variants}>
                    {mediaVariants.map(variant => {
                      const filename = mediaFilename(category, variant);
                      const asset = mediaAsset(filename);
                      if (!asset) return null;
                      return (
                        <a key={filename} className={styles.download} href={`/api/media/${filename}`} download={filename}
                          aria-label={`Baixar ${category.title}, ${variant.label}, PDF`}>
                          <span className={variant.theme === "Escuro" ? styles.dark : styles.light} aria-hidden="true" />
                          <span className={styles.variantText}>
                            <strong>{variant.label}</strong>
                            <small>PDF · {Math.round(asset.bytes / 1024)} KB</small>
                          </span>
                          <span aria-hidden="true" className={styles.arrow}>↓</span>
                        </a>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
          </>
        ) : (
          <section className={styles.locked}>
            <h2>{access === "locked" ? "Exclusivo para clientes pagantes" : "Não foi possível verificar seu acesso"}</h2>
            <p>{access === "locked"
              ? "O kit de mídia fica disponível assim que o pagamento do seu plano estiver confirmado e vigente."
              : "Tente novamente em instantes. Os downloads permanecem protegidos enquanto verificamos o pagamento."}</p>
            {access === "locked" ? <Link href="/dashboard/plans" className={styles.action}>Consultar plano</Link> : <Link href="/dashboard/media" className={styles.action}>Tentar novamente</Link>}
          </section>
        )}
      </section>
    </main>
  );
}

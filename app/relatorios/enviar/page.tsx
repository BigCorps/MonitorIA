import { listReportTargets } from "@/src/pdv/delegated-report-targets";
import { uploadSession } from "./session";
import { ReportForm } from "./report-form";
import styles from "./report.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Enviar relatórios", robots: { index: false, follow: false } };

async function loadUpload() {
  try {
    const session = await uploadSession();
    if (!session) return null;
    const targets = await listReportTargets(session.admin);
    return {
      expiresAt: session.expiresAt,
      targets: targets.map(({ id, label }) => ({ id, label })),
    };
  } catch {
    return "unavailable" as const;
  }
}

export default async function SendReportsPage() {
  const access = await loadUpload();
  return (
    <main className={styles.page}>
      <div className={styles.wrap}>
        <div className={styles.brand}><span aria-hidden="true">M</span>MonitorIA</div>
        <section className={styles.card} data-clarity-mask="true">
          <span className={styles.eyebrow}>RELATÓRIOS DE VENDAS</span>
          {access === "unavailable" ? (
            <>
              <h1>Serviço indisponível</h1>
              <p role="alert">Não foi possível consultar as unidades agora. <a href="/relatorios/enviar">Tentar novamente</a></p>
            </>
          ) : (
            <ReportForm access={access} />
          )}
        </section>
        <p className={styles.foot}>Acesso exclusivo para envio de arquivos</p>
      </div>
    </main>
  );
}

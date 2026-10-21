import type { ReactNode } from "react";
import { DashboardSidebar } from "../dashboard-sidebar";
import { DashboardSectionTabs } from "../dashboard-section-tabs";
import styles from "./storage.module.css";

export function StorageShell({organizationName,userEmail,children}:{organizationName:string;userEmail:string|null;children:ReactNode}) {
  return (
    <main className="dashboard-shell">
      <DashboardSidebar
        organizationName={organizationName}
        userEmail={userEmail}
        active="storage"
      />

      <section className={`dashboard-content ${styles.content}`}>
        <header className={styles.header}>
          <div>
            <span className="dashboard-eyebrow">
              DADOS · {organizationName.toUpperCase()}
            </span>
            <h1>Dados armazenados</h1>
            <p>
              Veja o que fica disponível no histórico e por quanto tempo as
              imagens e registros de cada fonte visual são mantidos.
            </p>
          </div>

        </header>

        <DashboardSectionTabs group="settings" />

        {children}
      </section>
    </main>
  );
}

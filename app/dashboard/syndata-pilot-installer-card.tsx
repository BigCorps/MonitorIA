import Link from "next/link";
import { hasSyndataAssistedSetup, syndataPilotDownloadUrl } from "@/src/lib/syndata-pilot-setup";
import styles from "./integration-installer-banner.module.css";

export async function SyndataPilotInstallerCard({organizationId,role}:{organizationId:string;role:string}) {
  if (!["owner","admin"].includes(role) || !await hasSyndataAssistedSetup(organizationId)) return null;
  return (
    <aside className={styles.banner} aria-label="Instalação assistida da MonitorIA">
      <div>
        <strong>MonitorIA para câmeras e caixas · Bom Preço</strong>
        <p>Instale a versão Windows 24/7 com integração Syndata. A equipe da MonitorIA conclui a configuração. O teste de 24 horas começa após a validação da integração.</p>
      </div>
      <div className={styles.actions}>
        {syndataPilotDownloadUrl() ? <a href="/api/installer/pdv-windows" className={styles.download}>Baixar instalador Windows</a>
          : <small className={styles.preview}>Instalador assinado em preparação para disponibilização.</small>}
        <Link href="/dashboard/installer/pair" className={styles.download}>Gerar código de conexão</Link>
      </div>
    </aside>
  );
}

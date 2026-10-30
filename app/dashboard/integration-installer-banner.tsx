import { getIntegrationWindowsInstaller } from "@/src/lib/integration-installer";
import styles from "./integration-installer-banner.module.css";

export async function IntegrationInstallerBanner() {
  const installer = await getIntegrationWindowsInstaller();
  if (installer.status !== "available") return null;
  return (
    <aside className={styles.banner} aria-labelledby="integration-installer-title">
      <div>
        <strong id="integration-installer-title">Versão Windows para integrações disponível</strong>
        <p>Piloto de conferência. A ativação da câmera e do caixa é feita na sua integração.</p>
      </div>
      <a href="/api/installer/integration/windows" className={styles.download}>
        Baixar para Windows
      </a>
    </aside>
  );
}

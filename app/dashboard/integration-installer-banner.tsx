import { getIntegrationWindowsInstaller } from "@/src/lib/integration-installer";
import styles from "./integration-installer-banner.module.css";

export async function IntegrationInstallerBanner() {
  const installer = await getIntegrationWindowsInstaller();
  if (installer.status !== "available") return null;
  return (
    <aside className={styles.banner} aria-labelledby="integration-installer-title">
      <div>
        <strong id="integration-installer-title">Downloads para integrações</strong>
        <p>Piloto de conferência. A ativação da câmera e do caixa é feita na sua integração.</p>
      </div>
      <div className={styles.actions}>
        <a href="/api/installer/integration/windows" className={styles.download}>
          Baixar para Windows
        </a>
        <a href="/api/installer/integration/android" className={styles.download}
          aria-describedby="integration-android-preview">
          APK para PDV
        </a>
        <small id="integration-android-preview" className={styles.preview}>
          Android 13 ou superior · Versão piloto validada na Ideal Life. Instalação nas demais lojas mediante autorização.
        </small>
      </div>
    </aside>
  );
}

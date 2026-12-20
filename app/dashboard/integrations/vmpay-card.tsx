import Link from "next/link";
import { getVmpaySetupScope } from "@/src/vmpay/setup-access";
import { VmpayCredentialForm } from "./vmpay-form";
import styles from "./integration-request.module.css";

export async function VmpayCard({ organizationId, userId }: { organizationId: string; userId: string }) {
  try {
    const scope = await getVmpaySetupScope();
    if (!scope || scope.organizationId !== organizationId || scope.userId !== userId) return null;
    return <section className={styles.pdvPilot} aria-labelledby="vmpay-heading">
      <div className={styles.pdvPilotHead}>
        <div className={styles.pdvPilotIcon} aria-hidden="true">▣</div>
        <div><small>VMpay · MERCADOS AUTÔNOMOS</small><h2 id="vmpay-heading">Conectar VMpay</h2></div>
      </div>
      <p>Gere a chave de API no painel VMpay com seu perfil de administrador e cadastre-a aqui. A integração começará após a validação das máquinas e do acesso de leitura.</p>
      <p><Link href="/ajuda/gerar-chave-api-vmpay">Como gerar a chave de API</Link></p>
      <VmpayCredentialForm configured={scope.configured} />
    </section>;
  } catch {
    // Do not expose secret-store/schema errors to the dashboard.
    return null;
  }
}

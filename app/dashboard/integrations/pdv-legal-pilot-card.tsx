import Link from "next/link";
import { getPdvPilotStatus } from "@/src/pdv-legal/pilot-access";
import { PdvLegalCredentialsForm } from "./pdv-legal-form";
import styles from "./integration-request.module.css";
import { loadPdvMonitoringSales } from "@/src/pdv-legal/monitoring-sales";

export async function PdvLegalPilotCard(props: {
  organizationId: string; userId: string; canManage: boolean;
}) {
  const status = await getPdvPilotStatus(props.organizationId, props.userId);
  const configured = status === "configured";
  const now=new Date();
  const operational=configured ? await loadPdvMonitoringSales({
    organizationId:props.organizationId,
    fromIso:new Date(now.getTime()-3600_000).toISOString(),
    toIso:now.toISOString(),
  }):{connected:false,sales:[]};
  return <section className={styles.pdvPilot} aria-labelledby="pdv-legal-heading">
    <div className={styles.pdvPilotHead}>
      <div className={styles.pdvPilotIcon} aria-hidden="true">▣</div>
      <div><small>INTEGRAÇÃO OPERACIONAL · CONFERÊNCIA INTELIGENTE</small>
        <h2 id="pdv-legal-heading">PDV Legal</h2></div>
      <span className={styles.pdvPilotStatus}>{operational.connected ? "Conectada · acompanhando as vendas"
          : configured ? "Configuração salva · aguardando ativação"
          : "Disponível para configuração"}</span>
    </div>
    <p>Quando a câmera estiver monitorando, as vendas do caixa aparecerão junto aos acontecimentos
      para facilitar a conferência, inclusive dos produtos cancelados.
      As informações ficam disponíveis após a venda ser registrada.</p>
    {status === "ready_for_configuration" || configured
      ? <PdvLegalCredentialsForm />
      : <p className={styles.pdvPilotNote}>A conexão ainda não foi liberada. Nosso suporte pode ajudar a preparar a integração.
          {status === "restricted" ? " Somente o administrador pode gerenciar credenciais." : ""}
        </p>}
    <p className={styles.pdvPilotNote}>Outros fornecedores podem ser solicitados abaixo, sem criar novos menus.{" "}
      <Link href="#solicitar-integracao">Solicitar outra integração</Link>.
    </p>
  </section>;
}

import Link from "next/link";
import { getPdvPilotStatus } from "@/src/pdv-legal/pilot-access";
import { PdvLegalCredentialsForm } from "./pdv-legal-form";
import styles from "./integration-request.module.css";

export async function PdvLegalPilotCard(props: {
  organizationId: string; userId: string; canManage: boolean;
}) {
  const status = await getPdvPilotStatus(props.organizationId, props.userId);
  const configured = status === "configured";
  return <section className={styles.pdvPilot} aria-labelledby="pdv-legal-heading">
    <div className={styles.pdvPilotHead}>
      <div className={styles.pdvPilotIcon} aria-hidden="true">▣</div>
      <div><small>INTEGRAÇÃO OPERACIONAL · CONFERÊNCIA INTELIGENTE</small>
        <h2 id="pdv-legal-heading">PDV Legal</h2></div>
      <span className={styles.pdvPilotStatus}>{configured ? "Configurada · pausada" : "Em homologação"}</span>
    </div>
    <p>Compare os produtos apresentados à câmera com as vendas do caixa, incluindo itens cancelados.
      A versão piloto avalia vendas após o pagamento; não acompanha o carrinho ao vivo.</p>
    {status === "ready_for_configuration" || configured
      ? <PdvLegalCredentialsForm />
      : <p className={styles.pdvPilotNote}>A conexão segura será habilitada após autorização formal,
          aprovação do banco e preparação do cofre. Nenhuma sincronização é iniciada nesta etapa.
          {status === "restricted" ? " Somente o administrador pode gerenciar credenciais." : ""}
        </p>}
    <p className={styles.pdvPilotNote}>Outros fornecedores podem ser solicitados abaixo, sem criar novos menus.{" "}
      <Link href="#solicitar-integracao">Solicitar outra integração</Link>.
    </p>
  </section>;
}

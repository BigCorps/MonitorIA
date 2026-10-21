"use client";

import Link from "next/link";
import { useState } from "react";
import styles from "./assistant-mcp-offer.module.css";

/** MCP is an optional alternative client, not an escape from source permissions
 * or a claim that another model can recover events never recorded by MonitorIA.
 */
export function AssistantMcpOffer({ suggested = false }: { suggested?: boolean }) {
  const [unsatisfied, setUnsatisfied] = useState(false);
  const visible = suggested || unsatisfied;
  return (
    <div className={styles.offer}>
      {!visible ? (
        <button type="button" className={styles.feedback} onClick={() => setUnsatisfied(true)}>
          Esta resposta não ajudou?
        </button>
      ) : (
        <div className={styles.details} role="note">
          <p>
            {suggested
              ? "Não encontrei informações suficientes para concluir essa pesquisa com segurança."
              : "Você pode reformular a pergunta ou explorar os mesmos dados no seu aplicativo de IA preferido."}
          </p>
          <p>
            O MCP conecta sua IA aos registros autorizados da MonitorIA. Não cria evidências
            que não foram capturadas nem amplia suas permissões.
          </p>
          <Link href="/dashboard/profile/mcp-connections">Conhecer e conectar via MCP</Link>
        </div>
      )}
    </div>
  );
}

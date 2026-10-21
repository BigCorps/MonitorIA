"use client";

import Link from "next/link";
import { useState } from "react";
import styles from "./assistant-mcp-offer.module.css";

/** MCP is an optional alternative client, not an escape from source permissions
 * or a claim that another model can recover events never recorded by MonitorIA.
 */
export function AssistantMcpOffer({ suggested = false, dark = false }: { suggested?: boolean; dark?: boolean }) {
  const [unsatisfied, setUnsatisfied] = useState(false);
  const visible = suggested || unsatisfied;
  return (
    <div className={`${styles.offer} ${dark ? styles.dark : ""}`}>
      {!visible ? (
        <button type="button" className={styles.feedback} onClick={() => setUnsatisfied(true)}>
          Esta resposta não ajudou?
        </button>
      ) : (
        <div className={styles.details} role="note">
          <p>
            {suggested
              ? "Se você deseja consultar os registros do MonitorIA em outro aplicativo de IA, pode conectar sua conta pelo MCP."
              : "Se a resposta não resolveu sua dúvida, faça uma pergunta mais específica. Você também pode conectar o MonitorIA à sua IA preferida."}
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
